// Entry point: pulls the newest code from GitHub, then runs bot.js. Uses Node built-ins only.
import fs from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('./', import.meta.url))
const DATA = path.join(ROOT, 'data')
const STATE = path.join(DATA, 'update.json')
const BACKUP = path.join(DATA, 'backup')
const STAGING = path.join(DATA, 'staging')
const KEEP = /^(data|node_modules|bin|\.git|config\.local\.js|\.env)(\/|$)/ // never touched by an update
const RESTART = 75

const log = (...a) => console.log('[update]', ...a)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const read = file => { try { return fs.readFileSync(file) } catch { return null } }
const state = () => { try { return JSON.parse(read(STATE)) || {} } catch { return {} } }
const saveState = s => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(s)) }
const put = (base, name, body) => {
  fs.mkdirSync(path.dirname(path.join(base, name)), { recursive: true })
  fs.writeFileSync(path.join(base, name), body)
}
const deps = body => { try { return JSON.stringify(JSON.parse(body).dependencies) } catch { return '' } }
const install = () => {
  const r = spawnSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: ROOT, stdio: 'inherit', timeout: 600000 })
  if (r.status !== 0) throw new Error('npm install failed')
}

/** Reads a GitHub tarball, dropping its top folder, unsafe paths and protected files. */
function untar(buf) {
  const files = []
  let long = ''
  for (let at = 0; at + 512 <= buf.length && buf[at];) {
    const h = buf.subarray(at, at + 512)
    const str = (a, b) => h.toString('utf8', a, b).replace(/\0.*$/s, '')
    const size = parseInt(str(124, 136).trim() || '0', 8)
    const type = str(156, 157) || '0'
    const body = buf.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') { long = body.toString().match(/\d+ path=([^\n]*)\n/)?.[1] || ''; continue }
    const full = long || [str(345, 500), str(0, 100)].filter(Boolean).join('/')
    long = ''
    const name = full.split('/').slice(1).join('/')
    if (type !== '0' || !name || name.split('/').includes('..') || path.isAbsolute(name) || KEEP.test(name)) continue
    files.push({ name, body })
  }
  return files
}

function rollback() {
  const now = state()
  if (!now.previous) return
  const changedDeps = deps(read(path.join(ROOT, 'package.json'))) !== deps(read(path.join(BACKUP, 'package.json')))
  for (const name of now.added) fs.rmSync(path.join(ROOT, name), { force: true })
  fs.cpSync(BACKUP, ROOT, { recursive: true })
  saveState({ ...now.previous, bad: now.sha }) // the broken commit is skipped until you push a new one
  if (changedDeps) try { install() } catch (e) { log(e.message) }
  log(`rolled back from ${now.sha.slice(0, 7)}`)
}

async function update() {
  const { default: config } = await import(`./config.js?t=${Date.now()}`)
  const src = config.update
  if (!src?.owner || !src?.repo) return
  const api = `${src.apiBase || 'https://api.github.com'}/repos/${src.owner}/${src.repo}`
  const get = async (url, accept = 'application/vnd.github+json') => {
    const res = await fetch(url, {
      headers: { 'user-agent': 'awais-xmd-bot', accept, ...(src.token ? { authorization: `Bearer ${src.token}` } : {}) },
      signal: AbortSignal.timeout(90000)
    })
    if (!res.ok) throw new Error(`GitHub ${res.status}`)
    return res
  }
  const old = state()
  const sha = (await (await get(`${api}/commits/${src.branch || 'main'}`, 'application/vnd.github.sha')).text()).trim()
  if (!/^[0-9a-f]{40}$/.test(sha) || sha === old.sha || sha === old.bad) return
  const files = untar(gunzipSync(Buffer.from(await (await get(`${api}/tarball/${sha}`)).arrayBuffer())))
  const names = files.map(f => f.name)
  if (!['package.json', 'index.js', 'bot.js', 'config.js'].every(n => names.includes(n))) {
    throw new Error('these files must be at the top of the repository: package.json, index.js, bot.js, config.js')
  }

  // refuse code that does not even parse
  fs.rmSync(STAGING, { recursive: true, force: true })
  for (const f of files) put(STAGING, f.name, f.body)
  for (const name of names.filter(n => /\.m?js$/.test(n))) {
    const r = spawnSync(process.execPath, ['--check', path.join(STAGING, name)])
    if (r.status !== 0) throw new Error(`${name} has a syntax error, keeping the current version`)
  }
  fs.rmSync(STAGING, { recursive: true, force: true })

  fs.rmSync(BACKUP, { recursive: true, force: true })
  const gone = (old.files || []).filter(n => !names.includes(n) && !KEEP.test(n))
  const added = names.filter(n => !fs.existsSync(path.join(ROOT, n)))
  for (const name of [...names, ...gone]) {
    const body = read(path.join(ROOT, name))
    if (body) put(BACKUP, name, body)
  }
  const needsInstall = deps(read(path.join(ROOT, 'package.json'))) !== deps(files.find(f => f.name === 'package.json').body)
  const { previous, ...last } = old
  saveState({ sha, files: names, added, previous: last })
  try {
    for (const f of files) put(ROOT, f.name, f.body)
    for (const name of gone) fs.rmSync(path.join(ROOT, name), { force: true })
    if (needsInstall) install()
  } catch (e) {
    rollback()
    throw e
  }
  log(`now on ${sha.slice(0, 7)}`)
}

/** Baileys 7.3.1 can drop healthy but slow links (408 loop): only give up after 90s of silence. */
function patchBaileys() {
  const file = fileURLToPath(new URL('./Socket/socket.js', import.meta.resolve('baileys')))
  const code = fs.readFileSync(file, 'utf8')
  const slow = 'diff > keepAliveIntervalMs + 5000'
  const ping = 'if (generation === keepAliveGeneration && !closed) {'
  if (code.includes(slow) && code.includes(ping)) fs.writeFileSync(file, code.replace(slow, 'diff > 90000').replace(ping, 'if (false) {'))
}

let child = null
let stopping = false
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
  stopping = true
  child ? child.kill(signal) : process.exit(0)
})

let crashes = 0
for (;;) {
  try { await update() } catch (e) { log('skipped:', e.message) }
  try { patchBaileys() } catch (e) { log('connection patch skipped:', e.message) }
  if (stopping) process.exit(0)
  const started = Date.now()
  const code = await new Promise(done => {
    child = spawn(process.execPath, [path.join(ROOT, 'bot.js'), ...process.argv.slice(2)], { cwd: ROOT, stdio: 'inherit' })
    child.on('exit', c => done(c ?? 1))
    child.on('error', () => done(1))
  })
  child = null
  if (stopping || code === 0) process.exit(code)
  if (code === RESTART) { crashes = 0; continue }
  crashes = Date.now() - started > 60000 ? 1 : crashes + 1
  if (crashes >= 3) rollback()
  await sleep(Math.min(30000, 2000 * crashes))
}
