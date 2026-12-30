// Media and network helpers every plugin can use as ctx.tools
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import PQueue from 'p-queue'
import config from '../config.js'
import { DATA, ROOT } from './store.js'

const require = createRequire(import.meta.url)
export const TMP = path.join(DATA, 'tmp')
fs.rmSync(TMP, { recursive: true, force: true })
fs.mkdirSync(TMP, { recursive: true })

const queue = new PQueue({ concurrency: config.limits.heavyJobs || 3 })
/** Runs a heavy job when a slot is free, so 50 users cannot exhaust the server. */
export const heavy = job => queue.add(job)

/** Runs a program without a shell, so user text can never become a shell command. */
export function run(file, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 180000, maxBuffer: 32 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr })
      const lines = String(stderr || error.message).trim().split('\n')
      reject(new Error(lines.slice(-3).join('\n').slice(0, 400)))
    })
  })
}

export function which(name) {
  for (const dir of [path.join(ROOT, 'bin'), ...String(process.env.PATH).split(path.delimiter)]) {
    const file = path.join(dir, name)
    try {
      fs.accessSync(file, fs.constants.X_OK)
      return file
    } catch {}
  }
  return null
}

function bundled(pkg, key) {
  try {
    const found = require(pkg)
    const file = key ? found[key] : found
    return file && fs.existsSync(file) ? file : null
  } catch {
    return null
  }
}

export const paths = {
  get ffmpeg() { return which('ffmpeg') || bundled('ffmpeg-static') },
  get ffprobe() { return which('ffprobe') || bundled('@ffprobe-installer/ffprobe', 'path') },
  get ytdlp() { return which('yt-dlp') },
  get magick() { return which('magick') || which('convert') },
  get python() { return which('python3') || which('python') }
}

const need = (name, file) => {
  if (!file) throw new Error(`${name} is not installed on this server.`)
  return file
}

export const tmpFile = ext => path.join(TMP, `${randomBytes(8).toString('hex')}.${String(ext).replace(/^\./, '')}`)
export const remove = (...files) => files.forEach(f => f && fs.rmSync(f, { force: true, recursive: true }))

export const ffmpeg = args => heavy(() => run(need('ffmpeg', paths.ffmpeg), ['-hide_banner', '-loglevel', 'error', '-y', ...args]))
export const magick = args => heavy(() => run(need('ImageMagick', paths.magick), args))

/** Buffer in, buffer out: convert(mp4, { from: 'mp4', to: 'mp3', args: ['-vn'] }) */
export async function convert(buffer, { from, to, args = [] }) {
  const input = tmpFile(from)
  const output = tmpFile(to)
  try {
    await fs.promises.writeFile(input, buffer)
    await ffmpeg(['-i', input, ...args, output])
    return await fs.promises.readFile(output)
  } finally {
    remove(input, output)
  }
}

function assertUrl(url) {
  const parsed = new URL(url)
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('Only http and https links work.')
  return parsed.href
}

const ytBase = () => [
  '--no-warnings', '--no-playlist', '--ignore-config', '--js-runtimes', `node:${process.execPath}`,
  ...(config.keys.youtubeCookies ? ['--cookies', config.keys.youtubeCookies] : [])
]

/** Video details without downloading. */
export async function ytInfo(url) {
  const { stdout } = await heavy(() => run(need('yt-dlp', paths.ytdlp), [...ytBase(), '-J', '--', assertUrl(url)]))
  return JSON.parse(stdout)
}

/** Downloads with yt-dlp and returns { buffer, ext, title }. type: 'video' | 'audio' */
export async function ytDownload(url, { type = 'video', maxHeight = 720 } = {}) {
  const dir = tmpFile('d')
  await fs.promises.mkdir(dir)
  const location = paths.ffmpeg ? ['--ffmpeg-location', paths.ffmpeg] : []
  const format = type === 'audio'
    ? ['-f', 'ba/b', '-x', '--audio-format', 'mp3']
    : ['-f', `bv*[height<=${maxHeight}]+ba/b[height<=${maxHeight}]/b`, '--merge-output-format', 'mp4', '-S', 'vcodec:h264,acodec:aac']
  try {
    await heavy(() => run(need('yt-dlp', paths.ytdlp), [
      ...ytBase(), ...location, ...format,
      '--max-filesize', `${config.limits.mediaMB}M`,
      '-o', path.join(dir, '%(title).80B.%(ext)s'), '--', assertUrl(url)
    ], { timeout: 300000 }))
    const [name] = await fs.promises.readdir(dir)
    if (!name) throw new Error(`Nothing was downloaded. The file may be over ${config.limits.mediaMB} MB.`)
    const ext = path.extname(name).slice(1)
    return { buffer: await fs.promises.readFile(path.join(dir, name)), ext, title: name.slice(0, -ext.length - 1) }
  } finally {
    remove(dir)
  }
}

/** YouTube search without an API key: [{ title, url, seconds, author }] */
export async function ytSearch(query, limit = 5) {
  const count = Math.min(20, Math.max(1, limit))
  const { stdout } = await heavy(() => run(need('yt-dlp', paths.ytdlp), [...ytBase(), '--flat-playlist', '-J', '--', `ytsearch${count}:${query}`]))
  return (JSON.parse(stdout).entries || []).map(v => ({
    title: v.title, url: v.url || `https://www.youtube.com/watch?v=${v.id}`, seconds: v.duration || 0, author: v.channel || v.uploader || ''
  }))
}

async function request(url, options = {}) {
  const res = await fetch(assertUrl(url), {
    ...options,
    headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AwaisXMD/2.0', ...options.headers },
    signal: options.signal || AbortSignal.timeout(options.timeout || 30000)
  })
  if (!res.ok) throw new Error(`Request failed (${res.status}).`)
  return res
}

export const fetchJson = async (url, options) => (await request(url, options)).json()
export const fetchText = async (url, options) => (await request(url, options)).text()

export async function fetchBuffer(url, options = {}) {
  const limit = config.limits.mediaMB * 1024 * 1024
  const res = await request(url, { timeout: 120000, ...options })
  const chunks = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > limit) throw new Error(`File is larger than ${config.limits.mediaMB} MB.`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** Server internet speed using speed.py */
export async function speedTest() {
  const { stdout } = await heavy(() => run(need('Python 3', paths.python), [path.join(ROOT, 'speed.py'), '--json'], { timeout: 90000 }))
  return JSON.parse(stdout)
}
