// Plugin loader. Pulls every .js file from github.com/<owner>/botcmd/plugins,
// plus ./plugins, and swaps them in without restarting. You never need to edit this file.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as tar from 'tar'
import config from './config.js'
import core from './lib/core.js'
import { DATA, ROOT } from './lib/store.js'
import { run } from './lib/tools.js'
import { log } from './lib/util.js'

const source = config.plugins
const API = source.apiBase || 'https://api.github.com'
const CACHE = path.join(DATA, 'plugins')
const CURRENT = path.join(CACHE, 'current.txt')
const LOCAL = path.join(ROOT, 'plugins')
const HOOKS = ['onMessage', 'onConnect', 'onCall', 'onGroupParticipants']

/** The live registry. Replaced as a whole on every reload. */
export const plugins = { commands: new Map(), list: [], hooks: emptyHooks(), version: 'none', errors: [] }

function emptyHooks() {
  return Object.fromEntries(HOOKS.map(name => [name, []]))
}

const listeners = []
export const onReload = fn => listeners.push(fn)

const headers = extra => ({
  'user-agent': 'awais-xmd-bot',
  'x-github-api-version': '2022-11-28',
  ...(source.token ? { authorization: `Bearer ${source.token}` } : {}),
  ...extra
})

let etag = ''
let lastSha = ''
async function latestSha() {
  const res = await fetch(`${API}/repos/${source.owner}/${source.repo}/commits/${source.branch}`, {
    headers: headers({ accept: 'application/vnd.github.sha', ...(etag ? { 'if-none-match': etag } : {}) }),
    signal: AbortSignal.timeout(15000)
  })
  if (res.status === 304) return lastSha
  if (!res.ok) throw new Error(`GitHub ${res.status} for ${source.owner}/${source.repo}@${source.branch}`)
  const sha = (await res.text()).trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('GitHub sent an unexpected answer')
  etag = res.headers.get('etag') || ''
  lastSha = sha
  return sha
}

async function download(sha) {
  const dir = path.join(CACHE, sha)
  if (fs.existsSync(dir)) return dir
  const res = await fetch(`${API}/repos/${source.owner}/${source.repo}/tarball/${sha}`, { headers: headers(), signal: AbortSignal.timeout(90000) })
  if (!res.ok) throw new Error(`Download failed (${res.status})`)
  const archive = Buffer.from(await res.arrayBuffer())
  if (archive.length > 50 * 1024 * 1024) throw new Error('Plugin repository is over 50 MB')
  const staging = `${dir}.part`
  fs.rmSync(staging, { recursive: true, force: true })
  fs.mkdirSync(staging, { recursive: true })
  const file = `${staging}.tgz`
  try {
    fs.writeFileSync(file, archive)
    await tar.x({ file, cwd: staging, strip: 1, filter: (_, entry) => !['SymbolicLink', 'Link'].includes(entry.type) })
    await installDependencies(staging)
    fs.renameSync(staging, dir)
  } finally {
    fs.rmSync(file, { force: true })
    fs.rmSync(staging, { recursive: true, force: true })
  }
  return dir
}

/** botcmd may ship a package.json when a plugin needs a package the bot does not have. */
async function installDependencies(dir) {
  const file = path.join(dir, 'package.json')
  if (!fs.existsSync(file)) return
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...pkg, type: 'module' }, null, 2))
  if (!Object.keys(pkg.dependencies || {}).length) return
  log('plugins', 'installing extra packages from botcmd/package.json')
  await run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: dir, timeout: 300000 })
}

function files(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    // names starting with _ or . are templates and helpers, not plugins
    if (entry.name.startsWith('_') || entry.name.startsWith('.') || entry.name === 'node_modules') return []
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return files(full)
    return entry.name.endsWith('.js') || entry.name.endsWith('.mjs') ? [full] : []
  }).sort()
}

function normalise(raw, origin) {
  const words = [...new Set((raw.commands || []).map(w => String(w).toLowerCase()))]
  if (raw.commands && (!words.length || words.some(w => !w || /\s/.test(w)))) throw new Error('"commands" must be words without spaces')
  if (words.length && typeof raw.run !== 'function') throw new Error('a plugin with commands needs a run(ctx) function')
  if (!words.length && !HOOKS.some(h => typeof raw[h] === 'function')) throw new Error('nothing to load: add "commands" + run, or a hook')
  return { ...raw, commands: words, name: String(raw.name || words[0] || path.basename(origin, '.js')).toLowerCase(), category: raw.category || 'misc', desc: raw.desc || '', origin }
}

async function importFolder(dir, origin, next) {
  let count = 0
  for (const file of files(dir)) {
    const label = path.relative(dir, file)
    try {
      const url = pathToFileURL(file)
      url.search = `v=${Math.trunc(fs.statSync(file).mtimeMs)}`
      const exported = (await import(url.href)).default
      if (!exported) throw new Error('no default export')
      for (const raw of [exported].flat()) {
        register(next, normalise(raw, origin === 'local' ? `local:${label}` : label))
        count++
      }
    } catch (e) {
      next.errors.push(`${label}: ${e.message}`)
      log('plugins', `could not load ${label}: ${e.message}`)
    }
  }
  return count
}

function register(next, plugin) {
  const taken = plugin.commands.filter(w => next.commands.has(w))
  if (taken.length) next.errors.push(`${plugin.origin}: already used: ${taken.join(', ')}`)
  const words = plugin.commands.filter(w => !next.commands.has(w))
  for (const w of words) next.commands.set(w, plugin)
  if (words.length) next.list.push(plugin)
  for (const hook of HOOKS) if (typeof plugin[hook] === 'function') next.hooks[hook].push(plugin)
}

async function build(dir, version) {
  const next = { commands: new Map(), list: [], hooks: emptyHooks(), version, errors: [] }
  for (const raw of core.filter(c => c.locked)) register(next, normalise(raw, 'core'))
  const remote = dir ? await importFolder(path.join(dir, source.folder || 'plugins'), 'botcmd', next) : 0
  const failed = next.errors.length
  await importFolder(LOCAL, 'local', next)
  for (const raw of core.filter(c => !c.locked)) {
    const plugin = normalise(raw, 'core')
    const words = plugin.commands.filter(w => !next.commands.has(w)) // botcmd wins
    if (words.length) register(next, { ...plugin, commands: words, name: words[0] })
  }
  return { next, remote, failed }
}

function newestCached() {
  try {
    const sha = fs.readFileSync(CURRENT, 'utf8').trim()
    return fs.existsSync(path.join(CACHE, sha)) ? sha : ''
  } catch {
    return ''
  }
}

function prune(keep) {
  for (const name of fs.readdirSync(CACHE)) {
    if (name !== 'current.txt' && !keep.includes(name)) fs.rmSync(path.join(CACHE, name), { recursive: true, force: true })
  }
}

let loading = null
const summary = () => ({ version: plugins.version, commands: plugins.commands.size, errors: plugins.errors })

/** Loads or refreshes all plugins. Safe to call at any time. */
export function loadPlugins({ force = false } = {}) {
  loading ||= (async () => {
    fs.mkdirSync(CACHE, { recursive: true })
    const previous = newestCached()
    let sha = ''
    let dir = ''
    if (source.owner && source.repo) {
      try {
        sha = await latestSha()
        if (!force && sha === plugins.version) return summary()
        dir = await download(sha)
      } catch (e) {
        log('plugins', `${e.message}. ${previous ? 'Using the last downloaded copy.' : 'Only built-in commands for now.'}`)
        if (plugins.version !== 'none' && !force) return summary()
        sha = previous
        dir = previous ? path.join(CACHE, previous) : ''
      }
    }
    const { next, remote, failed } = await build(dir, sha || 'local')
    // a broken push must not wipe out working commands
    if (!remote && failed && plugins.list.some(p => p.origin !== 'core')) {
      plugins.errors = next.errors
      return summary()
    }
    Object.assign(plugins, next)
    if (dir) {
      fs.writeFileSync(CURRENT, sha)
      prune([sha, previous])
    }
    log('plugins', `${plugins.list.length} plugins, ${plugins.commands.size} command words (${plugins.version.slice(0, 7)})`)
    for (const fn of listeners) fn()
    return summary()
  })().finally(() => { loading = null })
  return loading
}

export function watchPlugins() {
  const minutes = Math.max(1, Number(source.checkMinutes) || 5)
  setInterval(() => loadPlugins().catch(e => log('plugins', e.message)), minutes * 60000).unref()
}

/** What the website shows: one entry per plugin. */
export const catalog = () => plugins.list.map(p => ({
  name: p.name, commands: p.commands, category: p.category, desc: p.desc,
  premium: !!p.premium, owner: !!(p.owner || p.botOwner), group: !!p.group
}))
