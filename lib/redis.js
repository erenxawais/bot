// Upstash Redis over HTTPS: commands, pipelines and live "wake up" messages
import config from '../config.js'
import { log, sleep } from './util.js'

const base = String(config.upstash.url || '').replace(/\/+$/, '')
const authorization = `Bearer ${config.upstash.token}`
export const redisOn = !!(base && config.upstash.token)

let skew = 0
/** Time by the database's clock, so a host with a wrong clock does not drop pairing jobs. */
export const now = () => Date.now() + skew

async function post(path, body) {
  const res = await fetch(base + path, { method: 'POST', headers: { authorization }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) })
  const date = Date.parse(res.headers.get('date'))
  if (date) skew = Math.abs(date - Date.now()) > 5000 ? date - Date.now() : 0
  const data = await res.json().catch(() => null)
  if (!res.ok || !data) throw new Error(data?.error || `Upstash HTTP ${res.status}`)
  return data
}

export async function redis(...command) {
  const data = await post('', command)
  if (data.error) throw new Error(data.error)
  return data.result
}

export async function pipeline(commands) {
  const data = await post('/pipeline', commands)
  return data.map(item => {
    if (item.error) throw new Error(item.error)
    return item.result
  })
}

/** HGETALL answers as [field, value, …] over REST */
export const toObject = list => {
  const out = {}
  for (let i = 0; i < (list?.length || 0); i += 2) out[list[i]] = list[i + 1]
  return out
}

/** Listens on a channel for ever, reconnecting when the stream drops. */
export async function subscribe(channel, onMessage, onState) {
  let delay = 1000
  for (;;) {
    const abort = new AbortController()
    const recycle = setTimeout(() => abort.abort(), 15 * 60000) // never trust a silent stream for long
    const startedAt = Date.now()
    try {
      const res = await fetch(`${base}/subscribe/${channel}`, {
        method: 'POST',
        headers: { authorization, accept: 'text/event-stream' },
        signal: abort.signal
      })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      onState?.(true)
      const decoder = new TextDecoder()
      let buffer = ''
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop()
        for (const line of lines) {
          // data: message,<channel>,<payload>
          const match = line.match(/^data:\s*message,[^,]+,(.*)$/)
          if (match) onMessage(match[1].trim().replace(/^"|"$/g, ''))
        }
      }
    } catch (e) {
      // the 5 minute idle timeout and our own recycle are normal
      const idle = abort.signal.aborted || /terminated|timeout/i.test(e.message)
      if (!idle) log('redis', 'live link:', e.message)
    } finally {
      clearTimeout(recycle)
      onState?.(false)
    }
    delay = Date.now() - startedAt > 60000 ? 1000 : Math.min(60000, delay * 2)
    await sleep(delay)
  }
}
