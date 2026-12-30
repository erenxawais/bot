// Sending that survives a short disconnect
import { sleep } from './util.js'

/** Sends through the session's current socket, waiting up to 20s for a reconnect. */
export async function send(session, jid, content, options) {
  for (let attempt = 0; ; attempt++) {
    const sock = session.sock
    try {
      const sent = await sock.sendMessage(jid, content, options)
      if (sent?.key?.id) {
        session.messages.set(sent.key.id, sent) // so WhatsApp can ask for it again
        if (session.messages.size > 300) session.messages.delete(session.messages.keys().next().value)
      }
      return sent
    } catch (e) {
      if (attempt || !/connection closed/i.test(e.message)) throw e
      for (let i = 0; i < 40 && !session.dead && (session.sock === sock || session.status !== 'online'); i++) await sleep(500)
      if (session.dead) throw e
    }
  }
}
