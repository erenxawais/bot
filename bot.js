// AWAIS XMD — pairing and WhatsApp sessions. Nothing else lives here.
//   npm start                      start the server (pairing happens on the website)
//   node index.js 923001234567     also print a pairing code in this console
import fs from 'node:fs'
import path from 'node:path'
import { randomInt } from 'node:crypto'
import makeWASocket, {
  Browsers, DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore, useMultiFileAuthState
} from 'baileys'
import pino from 'pino'
import config from './config.js'
import { loadPlugins, watchPlugins } from './case.js'
import { deliver } from './lib/announce.js'
import { announced, linked as reportLinked, startCloud, userAdded, userRemoved } from './lib/cloud.js'
import { followAndJoin } from './lib/core.js'
import { attach, onConnect } from './lib/handler.js'
import { send } from './lib/send.js'
import { ensureYtDlp } from './lib/setup.js'
import { live, maxUsers, serverName, sessions } from './lib/state.js'
import { dropUser, flush, save, SESSIONS, user } from './lib/store.js'
import { inviteCode, log, mask, sleep } from './lib/util.js'

process.on('unhandledRejection', e => console.error('unhandled:', e?.message || e))
process.on('uncaughtException', e => console.error('uncaught:', e?.message || e))

const logger = pino({ level: config.logLevel || 'silent' })
const CODE_TTL = 180000
const CODE_CHARS = '123456789ABCDEFGHJKLMNPQRSTVWXYZ'

const newCode = () => /^[A-Z0-9]{8}$/i.test(config.bot.pairCode)
  ? config.bot.pairCode.toUpperCase()
  : Array.from({ length: 8 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('')
const pretty = code => code.match(/.{1,4}/g).join('-')
const isLinked = s => !!s.auth?.state.creds.account
const sessionDir = number => path.join(SESSIONS, number)

export class PairError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

// ───── WhatsApp Web version: only looked up when the bundled one is refused ─────
let version
async function refreshVersion() {
  for (const fetcher of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
    const found = await Promise.race([fetcher(), sleep(5000)]).catch(() => null)
    if (found?.isLatest) return void (version = found.version)
  }
}

// ───── sessions ─────
function smallCache(max = 1000) {
  const map = new Map()
  return {
    get: k => map.get(k),
    set: (k, v) => { map.set(k, v); if (map.size > max) map.delete(map.keys().next().value) },
    del: k => { map.delete(k) },
    flushAll: () => map.clear()
  }
}

function newSession(number) {
  const s = { number, status: 'connecting', retries: 0, attempts: 0, resends: 0, replaced: 0, messages: new Map(), groups: new Map(), seen: new Set(), retryCache: smallCache() }
  sessions.set(number, s)
  return s
}

async function authFor(s) {
  if (!s.auth) {
    const { state, saveCreds } = await useMultiFileAuthState(sessionDir(s.number))
    const keys = makeCacheableSignalKeyStore(state.keys, logger)
    let queue = Promise.resolve()
    s.auth = {
      state: { creds: state.creds, keys },
      save: () => (queue = queue.then(() => s.dead || saveCreds()).catch(e => log(mask(s.number), 'save:', e.message))),
      flush: () => queue
    }
  }
  return s.auth
}

function reconnectIn(s, ms) {
  clearTimeout(s.reconnect)
  if (s.dead) return
  s.reconnect = setTimeout(() => connect(s).catch(e => {
    log(mask(s.number), 'reconnect:', e.message)
    reconnectIn(s, 5000)
  }), ms)
}

async function connect(s) {
  if (s.dead) return
  const { state, save: saveCreds } = await authFor(s)
  if (s.dead) return
  s.groups.clear()
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger,
    browser: Browsers.ubuntu('Chrome'),
    keepAliveIntervalMs: 25000,
    connectTimeoutMs: state.creds.account ? 60000 : 20000,
    defaultQueryTimeoutMs: 60000,
    qrTimeout: 30000,
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    emitOwnEvents: false, // the bot's own replies are never read back as commands
    msgRetryCounterCache: s.retryCache,
    cachedGroupMetadata: async jid => s.groups.get(jid),
    getMessage: async key => s.messages.get(key.id)?.message
  })
  s.sock = sock
  sock.ev.on('creds.update', saveCreds)
  attach(sock, s, { unlink: () => removeSession(s.number, { logout: true }) })

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr, isNewLogin }) => {
    if (s.sock !== sock || s.dead) return
    try {
      if (isNewLogin) {
        clearTimeout(s.pairTimer)
        s.fresh = true
        dropUser(s.number) // a fresh link starts with a fresh record
        Object.assign(user(s.number), { since: Date.now(), consent: s.consent })
        save()
      }
      if (qr) { // the socket is ready for a pairing request
        if (s.onReady) {
          s.onReady.resolve(sock)
          s.onReady = null
        } else if (s.code && s.codeSock !== sock && !isLinked(s) && s.resends++ < 5) {
          s.codeSock = sock // the link dropped while a code was on screen: register it again
          await sock.requestPairingCode(s.number, s.code).catch(e => sock.end(e))
        }
      }
      if (connection === 'open') {
        Object.assign(s, { status: 'online', openedAt: Date.now(), retries: 0, code: null })
        clearTimeout(s.pairTimer)
        log(mask(s.number), 'connected')
        onOpen(s).catch(e => log(mask(s.number), 'open:', e.message))
      }
      if (connection === 'close') await onClose(s, lastDisconnect?.error)
    } catch (e) {
      log(mask(s.number), 'connection:', e.message)
    }
  })
}

async function onClose(s, error) {
  const code = error?.output?.statusCode
  s.status = 'offline'
  log(mask(s.number), `disconnected (${code || '?'}) ${error?.message || ''}`)
  if (code === 405) await refreshVersion()
  if (code === DisconnectReason.forbidden) return removeSession(s.number, { expected: s })
  if (!isLinked(s)) return retryPairing(s)
  if (code === DisconnectReason.loggedOut) return removeSession(s.number, { expected: s })

  const healthy = s.openedAt && Date.now() - s.openedAt > 10000
  if (healthy && Date.now() - s.openedAt > 300000) s.replaced = 0
  s.openedAt = 0
  if (code === DisconnectReason.connectionReplaced) {
    if (++s.replaced > 3) return log(mask(s.number), 'opened somewhere else. Stop the other copy, then restart.')
    return reconnectIn(s, 30000)
  }
  reconnectIn(s, code === DisconnectReason.restartRequired ? 0 : healthy ? 500 : Math.min(60000, 2000 * 2 ** s.retries++))
}

// WhatsApp rejects a half finished login, so clear it and connect as a new device
async function retryPairing(s) {
  const pending = s.onReady ? s.attempts < 3 : s.code && Date.now() < s.pairingUntil
  if (!pending) {
    s.onReady?.reject(new Error('Could not reach WhatsApp. Try again.'))
    return removeSession(s.number, { expected: s })
  }
  const { creds } = s.auth.state
  Object.assign(creds, { me: undefined, pairingCode: undefined, registered: false })
  await s.auth.save()
  reconnectIn(s, Math.min(5000, 500 * ++s.attempts))
}

async function onOpen(s) {
  if (s.opening) return
  s.opening = true
  try {
    const record = user(s.number)
    record.since ||= Date.now()
    const consent = record.consent
    userAdded(s.number, s.fresh)
    s.fresh = false
    reportLinked(s.ticket)
    let done = null
    // Once only, and only what was shown before pairing. Unfollowing later is respected.
    if (consent && !record.joined) {
      record.joined = true
      save()
      done = await followAndJoin(s, consent)
    }
    if (!record.welcomed) {
      await welcome(s, consent, done)
      record.welcomed = true
      save()
    }
    await onConnect(s)
    deliver(announced).catch(e => log('announce', e.message))
  } finally {
    s.opening = false
  }
}

async function welcome(s, consent, done) {
  const p = config.bot.prefix
  const lines = [
    `✅ *${config.bot.name} connected* (${serverName})`,
    '',
    `🔐 A pairing code was requested for this number and used to link this device just now. If that wasn't you, remove it right away: WhatsApp › Linked devices.`,
    '',
    `Send ${p}menu to see the commands.`, `Only you can use them. ${p}mode public lets others in.`
  ]
  if (done?.followed) lines.push('', `📢 As shown on the pairing page, you now follow: ${consent.names.join(', ')}`)
  if (done?.joined) lines.push(`👥 You joined: ${consent.group || 'the updates group'}`)
  lines.push('', `Unfollow or leave any time. To disconnect: WhatsApp › Linked devices, or ${p}unlink confirm.`, config.links.website, '', config.bot.footer)
  await send(s, `${s.number}@s.whatsapp.net`, { text: lines.join('\n') })
}

/** Ends a session and deletes its keys. */
export async function removeSession(number, { expected, logout } = {}) {
  const s = sessions.get(number)
  if (expected && s !== expected) return
  if (s) {
    s.dead = true
    clearTimeout(s.reconnect)
    clearTimeout(s.pairTimer)
    s.onReady?.reject(new Error('Pairing was cancelled.'))
    sessions.delete(number) // free the slot before any await
    if (logout && s.status === 'online') await s.sock.logout().catch(() => {})
    s.sock?.end?.(undefined)
    await s.auth?.flush()
    if (sessions.has(number)) return // paired again in the meantime
  }
  fs.rmSync(sessionDir(number), { recursive: true, force: true })
  dropUser(number)
  userRemoved(number)
}

/** Returns an 8 character code for WhatsApp › Linked devices › Link with phone number. */
export async function pair(number, { consent, ticket } = {}) {
  if (!/^[1-9]\d{7,14}$/.test(number)) throw new PairError('Use the number with country code, for example 923001234567.')
  if (live.banned.has(number)) throw new PairError('This number cannot be paired.', 403)
  const current = sessions.get(number)
  if (current && isLinked(current)) throw new PairError('This number is already linked. Remove it in WhatsApp › Linked devices first.', 409)
  if (current) await removeSession(number) // replace a code that was never used
  if (sessions.size >= maxUsers) throw new PairError('This server is full.', 503)

  const s = newSession(number)
  Object.assign(s, { consent, ticket })
  let timeout
  try {
    fs.rmSync(sessionDir(number), { recursive: true, force: true })
    const ready = new Promise((resolve, reject) => { s.onReady = { resolve, reject } })
    ready.catch(() => {})
    await connect(s)
    const sock = await Promise.race([ready, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('WhatsApp did not respond. Try again.')), 25000)
    })])
    Object.assign(s, { code: newCode(), codeSock: sock, pairingUntil: Date.now() + CODE_TTL })
    await sock.requestPairingCode(number, s.code)
    s.pairTimer = setTimeout(() => { if (!isLinked(s)) removeSession(number, { expected: s }) }, CODE_TTL)
    return pretty(s.code)
  } catch (e) {
    await removeSession(number, { expected: s })
    throw new PairError(e.message || 'Pairing failed.', 502)
  } finally {
    clearTimeout(timeout)
  }
}

async function restoreSessions() {
  const numbers = fs.readdirSync(SESSIONS).filter(n => /^\d{8,15}$/.test(n))
  log('sessions', `restoring ${numbers.length}`)
  for (const number of numbers) {
    const s = newSession(number)
    try {
      await authFor(s)
    } catch (e) {
      log(mask(number), 'could not read session:', e.message)
      sessions.delete(number)
      continue
    }
    if (!isLinked(s)) { await removeSession(number); continue } // half finished pairing
    connect(s).catch(e => { log(mask(number), e.message); reconnectIn(s, 5000) })
    await sleep(300)
  }
}

// ───── start ─────
let stopping = false
async function shutdown(exitCode) {
  if (stopping) return
  stopping = true
  await Promise.race([Promise.allSettled([...sessions.values()].map(s => s.auth?.flush())), sleep(2000)])
  flush()
  process.exit(exitCode)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => shutdown(0))
process.on('axmd:restart', () => shutdown(75)) // index.js pulls the new code and starts again

log('boot', `${config.bot.name} · ${serverName} · up to ${maxUsers} users`)
// sites change often: keep yt-dlp current on long-running servers
setInterval(() => ensureYtDlp().catch(e => log('yt-dlp', e.message)), 864e5).unref()
ensureYtDlp().catch(e => log('yt-dlp', e.message)) // install on start if missing
await loadPlugins()
watchPlugins()
await restoreSessions()
startCloud({ pair, remove: removeSession }).catch(e => log('cloud', e.message))

const argument = String(process.argv[2] || '').replace(/\D/g, '')
if (argument) {
  const channels = live.settings.channels
  const group = live.settings.group
  const names = channels.map(c => c.name)
  if (channels.length || group?.link) console.log(`Pairing will follow: ${names.join(', ') || '-'}${group?.link ? ` and join: ${group.name || group.link}` : ''}`)
  const consent = { channels: channels.map(c => c.jid), names, invite: inviteCode(group?.link), group: group?.name }
  pair(argument, { consent })
    .then(code => console.log(`\n  PAIRING CODE: ${code}\n  WhatsApp › Linked devices › Link a device › Link with phone number (valid 3 minutes)\n`))
    .catch(e => console.log('Pairing failed:', e.message))
} else {
  setInterval(() => {}, 60000) // stay alive while waiting for the first pairing
}
