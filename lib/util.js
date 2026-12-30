// Small shared helpers
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
export const digits = value => String(value || '').split('@')[0].split(':')[0].replace(/\D/g, '')
export const mask = n => (n.length > 7 ? `${n.slice(0, 4)}***${n.slice(-3)}` : n)

export const log = (scope, ...args) => console.log(`[${new Date().toISOString().slice(11, 19)}] [${scope}]`, ...args)

export function uptime(seconds = process.uptime()) {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor(seconds / 3600) % 24
  const m = Math.floor(seconds / 60) % 60
  return `${d ? `${d}d ` : ''}${h}h ${m}m`
}

const hits = new Map()
/** True while `key` has used fewer than `max` slots in the last `windowMs`. */
export function rateLimit(key, max, windowMs) {
  const now = Date.now()
  const recent = (hits.get(key) || []).filter(t => now - t < windowMs)
  if (recent.length >= max) return false
  recent.push(now)
  hits.set(key, recent)
  if (hits.size > 5000) for (const k of hits.keys()) { hits.delete(k); if (hits.size <= 4000) break }
  return true
}

export const inviteCode = link => String(link || '').match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{10,})/)?.[1] || null
