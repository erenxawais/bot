// Delivers admin announcements to each linked user's own "Message yourself" chat
import config from '../config.js'
import { send } from './send.js'
import { save, user } from './store.js'
import { isPremium, live, serverId, sessions } from './state.js'
import { log, sleep } from './util.js'

const WEEK = 7 * 864e5

function wants(announcement, number, record) {
  const { id, at, target } = announcement
  if (record.news === false || Date.now() - at > WEEK) return false
  if (at < (record.since || 0) || record.seen?.includes(id)) return false
  if (target === 'premium') return isPremium(number)
  if (target?.startsWith('server:')) return Number(target.slice(7)) === serverId
  return true
}

let running = false
let again = false

/** Sends whatever is still pending. `onSent(id)` is called for each delivery. */
export async function deliver(onSent) {
  if (running) return void (again = true)
  running = true
  try {
    do {
      again = false
      for (const [number, session] of sessions) {
        if (session.status !== 'online') continue
        const record = user(number)
        for (const item of [...live.announcements].reverse()) {
          if (!wants(item, number, record)) continue
          try {
            const me = `${number}@s.whatsapp.net`
            await send(session, me, { text: `📢 *${config.bot.name}*\n\n${item.text}\n\n_Turn these off with ${record.prefix || config.bot.prefix}news off_` })
            record.seen = [...(record.seen || []), item.id].slice(-30)
            save()
            onSent?.(item.id)
          } catch (e) {
            log('announce', e.message)
          }
          await sleep(1200) // gentle pace
        }
      }
    } while (again)
  } finally {
    running = false
  }
}
