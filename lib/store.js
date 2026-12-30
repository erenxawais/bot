// Local storage: one small JSON file, written atomically
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('../', import.meta.url))
export const DATA = path.join(ROOT, 'data')
export const SESSIONS = path.join(DATA, 'sessions')
const FILE = path.join(DATA, 'db.json')

fs.mkdirSync(SESSIONS, { recursive: true })

function read() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') {
      console.error('data/db.json is damaged, keeping a copy:', e.message)
      fs.copyFileSync(FILE, `${FILE}.broken-${Date.now()}`)
    }
    return {}
  }
}

const db = read()
db.users ||= {}
db.cache ||= {}
db.instance ||= randomUUID()

let timer = null
export function flush() {
  clearTimeout(timer)
  timer = null
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(db))
  fs.renameSync(`${FILE}.tmp`, FILE)
}
export function save() {
  timer ||= setTimeout(flush, 400)
}

export const instanceId = db.instance
export const cache = db.cache
/** Persistent record of one linked number. */
export const user = number => (db.users[number] ||= {})
export const peekUser = number => db.users[number]
export function dropUser(number) {
  delete db.users[number]
  save()
}
flush()
