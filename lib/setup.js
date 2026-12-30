// Runs after `npm install`: fetches yt-dlp and reports what the server has.
// It never fails the install.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const BIN = path.join(ROOT, 'bin')
const TARGET = path.join(BIN, 'yt-dlp')
const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'

const works = (file, args = ['--version']) => {
  try {
    execFileSync(file, args, { stdio: 'ignore', timeout: 30000 })
    return true
  } catch {
    return false
  }
}

function asset() {
  if (process.platform === 'win32') return null // install with your package manager
  if (process.platform !== 'linux') return 'yt-dlp' // Termux and macOS: the Python build
  const musl = !process.report.getReport().header.glibcVersionRuntime
  if (process.arch === 'x64') return musl ? 'yt-dlp_musllinux' : 'yt-dlp_linux'
  if (process.arch === 'arm64') return musl ? 'yt-dlp_musllinux_aarch64' : 'yt-dlp_linux_aarch64'
  return 'yt-dlp' // other CPUs: the Python build
}

// Termux: install what is missing with pkg
function termuxPackages() {
  if (!process.env.PREFIX?.includes('com.termux')) return
  for (const [tool, flag, pkg] of [['python3', '--version', 'python'], ['ffmpeg', '-version', 'ffmpeg']]) {
    if (works(tool, [flag])) continue
    try { execFileSync('pkg', ['install', '-y', pkg], { stdio: 'inherit', timeout: 600000 }) } catch (e) { console.warn(`pkg install ${pkg} failed: ${e.message}`) }
  }
}

const download = async url => {
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

/** Installs or refreshes bin/yt-dlp. Sites change often, so it updates weekly. */
export async function ensureYtDlp({ maxAgeDays = 7 } = {}) {
  termuxPackages()
  const name = asset()
  if (!name) return
  const age = fs.existsSync(TARGET) ? Date.now() - fs.statSync(TARGET).mtimeMs : Infinity
  if (age < maxAgeDays * 864e5) return
  const [file, sums] = await Promise.all([download(`${RELEASE}/${name}`), download(`${RELEASE}/SHA2-256SUMS`)])
  const expected = sums.toString().split('\n').map(l => l.trim().split(/\s+/)).find(([, n]) => n === name)?.[0]
  if (createHash('sha256').update(file).digest('hex') !== expected) throw new Error('yt-dlp checksum does not match')
  fs.mkdirSync(BIN, { recursive: true })
  fs.writeFileSync(`${TARGET}.new`, file, { mode: 0o755 })
  if (!works(`${TARGET}.new`)) {
    fs.rmSync(`${TARGET}.new`)
    throw new Error('downloaded yt-dlp does not run here')
  }
  fs.renameSync(`${TARGET}.new`, TARGET)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await ensureYtDlp().catch(e => console.warn('yt-dlp not installed:', e.message))
  const has = name => works(name, name === 'ffmpeg' ? ['-version'] : ['--version'])
  for (const tool of ['ffmpeg', 'magick', 'convert', 'python3', 'wget']) {
    console.log(`${has(tool) ? 'found  ' : 'missing'} ${tool}`)
  }
  console.log(`${fs.existsSync(TARGET) ? 'found  ' : 'missing'} yt-dlp (bin/)`)
  console.log('ffmpeg also ships with the ffmpeg-static package, and images work with sharp and jimp.')
}
