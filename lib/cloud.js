// Link to the website through Upstash. The bot only makes outgoing connections,
// so no open port or public address is needed on the host.
import fs from 'node:fs'
import path from 'node:path'
import config from '../config.js'
import { catalog, loadPlugins, onReload, plugins } from '../case.js'
import { deliver } from './announce.js'
import { now, pipeline, redis, redisOn, subscribe, toObject } from './redis.js'
import { DATA, instanceId, peekUser } from './store.js'
import { applyRemote, defaultSettings, live, maxUsers, serverId, serverName, sessions } from './state.js'
import { log, sleep } from './util.js'

const K = {
  servers: 'axmd:servers', beat: `axmd:beat:${serverId}`, queue: `axmd:q:${serverId}`, wake: 'axmd:wake',
  users: 'axmd:users', settings: 'axmd:settings', premium: 'axmd:premium', banned: 'axmd:banned',
  announcements: 'axmd:ann', catalog: 'axmd:catalog'
}
const every = Math.max(20, Number(config.timing.heartbeatSeconds) || 60)
let ready = false
let build = ''
try { build = JSON.parse(fs.readFileSync(path.join(DATA, 'update.json'), 'utf8')).sha?.slice(0, 7) || '' } catch {}
let actions = {}
let lastSync = 0

const guard = (label, fn) => (...args) => Promise.resolve(fn(...args)).catch(e => log('cloud', `${label}: ${e.message}`))

const status = () => ({
  instance: instanceId, name: serverName, max: maxUsers, at: Date.now(),
  users: sessions.size,
  online: [...sessions.values()].filter(s => s.status === 'online').length,
  uptime: Math.floor(process.uptime()),
  memoryMB: Math.round(process.memoryUsage().rss / 1048576),
  commands: plugins.commands.size,
  plugins: plugins.version.slice(0, 7),
  errors: plugins.errors.length,
  build
})

const record = number => JSON.stringify({ server: serverId, since: peekUser(number)?.since || Date.now() })

/**
 * `fresh` means the person just linked here, so an older copy on another server is removed.
 * A restored session only fills a missing entry, so it never takes a number back.
 */
export const userAdded = guard('user', async (number, fresh) => {
  if (!ready) return
  if (!fresh) return redis('HSETNX', K.users, number, record(number))
  const previous = JSON.parse(await redis('HGET', K.users, number) || 'null')
  await redis('HSET', K.users, number, record(number))
  if (previous && previous.server !== serverId) {
    await redis('LPUSH', `axmd:q:${previous.server}`, JSON.stringify({ type: 'remove', number, at: Date.now() }))
    await redis('PUBLISH', K.wake, `${previous.server}:jobs`)
  }
})
export const userRemoved = guard('user', async number => {
  if (!ready) return
  const entry = await redis('HGET', K.users, number)
  // the person may already be linked on another server: leave that entry alone
  if (entry && JSON.parse(entry).server === serverId) await redis('HDEL', K.users, number)
})
export const linked = guard('linked', ticket => ready && ticket && redis('SET', `axmd:linked:${ticket}`, '1', 'EX', 600))
export const announced = guard('announced', id => ready && redis('INCR', `axmd:annsent:${id}`))

const publishCatalog = guard('catalog', () => ready && redis('SET', K.catalog, JSON.stringify(catalog())))

const beatTtl = every * 3 + 20

/** Writes this server's status. Returns the previous entry if another bot wrote it. */
async function beat() {
  const previous = await redis('SET', K.beat, JSON.stringify(status()), 'EX', beatTtl, 'GET') // one command, not two
  return previous && JSON.parse(previous).instance !== instanceId ? previous : null
}

/** Takes settings, premium list, bans and announcements from the website. */
async function sync() {
  lastSync = Date.now()
  const [settings, premium, banned, announcements] = await pipeline([
    ['GET', K.settings], ['HGETALL', K.premium], ['SMEMBERS', K.banned], ['LRANGE', K.announcements, 0, 19]
  ])
  applyRemote({
    settings: settings ? JSON.parse(settings) : null,
    premium: toObject(premium),
    banned: banned || [],
    announcements: (announcements || []).map(a => JSON.parse(a))
  })
  for (const number of live.banned) if (sessions.has(number)) await actions.remove(number, { logout: true })
  deliver(announced).catch(e => log('announce', e.message))
}

async function handle(job) {
  if (job.type === 'remove') return actions.remove(job.number, { logout: true })
  if (job.type !== 'pair' || now() - job.at > 45000) return // the visitor has given up
  let result
  try {
    result = { code: await actions.pair(job.number, { consent: job.consent, ticket: job.id }) }
  } catch (e) {
    result = { error: e.message, status: e.status || 500 }
  }
  await redis('SET', `axmd:res:${job.id}`, JSON.stringify(result), 'EX', 120)
  await beat()
}

let draining = false
let again = false
async function drain() {
  if (draining) return void (again = true)
  draining = true
  try {
    do {
      again = false
      let raw
      while ((raw = await redis('RPOP', K.queue))) guard('job', handle)(JSON.parse(raw))
    } while (again) // a wake message arrived while the last pop was in flight
  } finally {
    draining = false
  }
}

function onWake(message) {
  const [target, action] = message.split(':')
  if (target !== 'all' && Number(target) !== serverId) return
  if (action === 'jobs') guard('jobs', drain)()
  if (action === 'restart') process.emit('axmd:restart')
  if (action === 'sync') guard('sync', sync)()
  if (action === 'reload') guard('reload', () => loadPlugins({ force: true }))()
}

/** Refuses to run two bots with the same server number. */
async function claim() {
  for (;;) {
    const current = await redis('GET', K.beat)
    if (!current || JSON.parse(current).instance === instanceId) return beat()
    log('cloud', `Server number ${serverId} is in use by another bot. Set a different server.number in config.js. Checking again in 60s.`)
    await sleep(60000)
  }
}

/** Removes website entries for users this server no longer has. */
async function reconcile() {
  const all = toObject(await redis('HGETALL', K.users))
  const stale = Object.entries(all).filter(([n, v]) => JSON.parse(v).server === serverId && !sessions.has(n)).map(([n]) => n)
  if (stale.length) await redis('HDEL', K.users, ...stale)
  const missing = [...sessions.keys()].filter(n => !all[n])
  if (missing.length) await redis('HSET', K.users, ...missing.flatMap(n => [n, record(n)]))
}

export async function startCloud(handlers) {
  actions = handlers
  if (!redisOn) return log('cloud', 'Upstash is not set in config.js: website pairing and the admin panel are off.')
  if (!(serverId >= 1 && serverId <= 100)) return log('cloud', 'config.server.number must be 1 to 100.')
  for (;;) {
    try {
      await claim()
      await pipeline([
        ['HSET', K.servers, serverId, JSON.stringify({ name: serverName, max: maxUsers, seen: Date.now() })],
        ['SET', K.settings, JSON.stringify(defaultSettings()), 'NX'] // only the very first server writes these
      ])
      break
    } catch (e) {
      log('cloud', `cannot reach Upstash (${e.message}). Retrying in 30s.`)
      await sleep(30000)
    }
  }
  ready = true
  await guard('reconcile', reconcile)()
  await guard('sync', sync)()
  await publishCatalog()
  onReload(publishCatalog)

  let beats = 0
  setInterval(guard('heartbeat', async () => {
    const other = await beat()
    if (other) {
      await redis('SET', K.beat, other, 'EX', beatTtl) // give the number back to the bot that holds it
      return log('cloud', `another bot took server number ${serverId}`)
    }
    if (++beats % 15 === 0) await drain() // safety net if a wake message was missed
    if (Date.now() - lastSync > config.timing.syncMinutes * 60000) await sync()
  }), every * 1000)

  let downSince = Date.now()
  subscribe(K.wake, onWake, connected => {
    if (!connected) return void (downSince ||= Date.now())
    const outage = downSince ? Date.now() - downSince : 0
    downSince = 0
    guard('jobs', drain)()
    if (outage > 15000) guard('sync', sync)() // routine reconnects take a second: nothing to catch up on
  })
  // if this host cannot hold the live link open, ask for jobs every few seconds instead
  setInterval(() => {
    if (downSince && Date.now() - downSince > 15000) guard('jobs', drain)()
  }, 5000)
  log('cloud', `${serverName} (#${serverId}) is connected to the website.`)
}
