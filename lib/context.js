// Builds the `ctx` object that every plugin receives
import { downloadMediaMessage, getContentType, jidNormalizedUser, normalizeMessageContent } from 'baileys'
import pino from 'pino'
import config from '../config.js'
import * as tools from './tools.js'
import { send } from './send.js'
import { save, user } from './store.js'
import { botOwner, isPremium, live, serverId, serverName } from './state.js'
import { digits, log } from './util.js'

const quiet = pino({ level: 'silent' })
const MEDIA = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', stickerMessage: 'sticker', documentMessage: 'document' }

export function textOf(content) {
  if (!content) return ''
  const flow = content.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson
  if (flow) {
    try { return JSON.parse(flow).id || '' } catch { return '' }
  }
  return content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption ||
    content.videoMessage?.caption || content.documentMessage?.caption || content.buttonsResponseMessage?.selectedButtonId ||
    content.listResponseMessage?.singleSelectReply?.selectedRowId || content.templateButtonReplyMessage?.selectedId || ''
}

function mediaFrom(session, content, key) {
  const type = getContentType(content)
  if (!MEDIA[type]) return null
  const node = content[type]
  return {
    kind: MEDIA[type],
    mime: node.mimetype || '',
    size: Number(node.fileLength || 0),
    seconds: Number(node.seconds || 0),
    animated: !!node.isAnimated,
    async download() {
      if (this.size > config.limits.mediaMB * 1024 * 1024) throw new Error(`File is larger than ${config.limits.mediaMB} MB.`)
      return downloadMediaMessage({ key, message: content }, 'buffer', {}, { logger: quiet, reuploadRequest: session.sock.updateMediaMessage })
    }
  }
}

/** Per-session key/value storage for plugins. */
const storeFor = session => ({
  get: (key, fallback) => user(session.number).data?.[key] ?? fallback,
  set(key, value) {
    ;(user(session.number).data ||= {})[key] = value
    save()
  },
  del(key) {
    delete user(session.number).data?.[key]
    save()
  }
})

export function sessionPrefs(number) {
  const record = user(number)
  return { prefix: record.prefix || config.bot.prefix, mode: record.mode || config.bot.mode }
}

export function buildContext(session, m) {
  const content = normalizeMessageContent(m.message)
  if (!content) return null
  const sock = session.sock
  const chat = m.key.remoteJid
  const isGroup = chat.endsWith('@g.us')
  const fromMe = !!m.key.fromMe
  const me = [sock.user.id, sock.user.lid].filter(Boolean).map(jidNormalizedUser)

  // WhatsApp identifies people by phone number or by a private "LID": keep both
  const ids = fromMe
    ? me
    : [isGroup ? m.key.participant : chat, isGroup ? m.key.participantAlt : m.key.remoteJidAlt].filter(Boolean).map(jidNormalizedUser)
  const phones = fromMe ? [session.number] : ids.filter(id => id.endsWith('@s.whatsapp.net')).map(digits)

  const info = content[getContentType(content)]?.contextInfo
  let quoted = null
  if (info?.quotedMessage) {
    const q = normalizeMessageContent(info.quotedMessage)
    const key = { remoteJid: chat, id: info.stanzaId, participant: info.participant, fromMe: me.includes(jidNormalizedUser(info.participant || '')) }
    quoted = { key, sender: info.participant, text: textOf(q), media: mediaFrom(session, q, key), message: info.quotedMessage }
  }

  const ctx = {
    m, session, chat, isGroup, fromMe, me, quoted,
    get sock() { return session.sock },
    sender: ids[0],
    senderIds: ids,
    senderNumber: phones[0] || digits(ids[0]),
    pushName: m.pushName || '',
    text: textOf(content).trim(),
    media: mediaFrom(session, content, m.key),
    mentions: info?.mentionedJid || [],
    /** true when the message was typed by the person who linked this account */
    isOwner: fromMe,
    /** true for the number in config.bot.ownerNumber */
    isBotOwner: phones.includes(botOwner),
    isPremium: phones.some(isPremium),
    command: '', args: [], q: '', prefix: sessionPrefs(session.number).prefix,
    config, tools, log,
    store: storeFor(session),
    server: { id: serverId, name: serverName },
    get settings() { return live.settings },

    reply: content => send(session, chat, typeof content === 'string' ? { text: content } : content, { quoted: m }),
    send: (content, options) => send(session, chat, typeof content === 'string' ? { text: content } : content, options),
    sendTo: (jid, content, options) => send(session, jid, typeof content === 'string' ? { text: content } : content, options),
    react: emoji => send(session, chat, { react: { text: emoji, key: m.key } }),

    async groupMetadata(fresh = false) {
      if (!isGroup) return null
      let meta = !fresh && session.groups.get(chat)
      if (!meta) {
        meta = await session.sock.groupMetadata(chat)
        session.groups.set(chat, meta)
      }
      return meta
    },
    async isAdmin(jids = ids) {
      const meta = await ctx.groupMetadata()
      const want = new Set(jids.map(jidNormalizedUser))
      return !!meta?.participants.some(p =>
        p.admin && [p.id, p.lid, p.phoneNumber].filter(Boolean).some(id => want.has(jidNormalizedUser(id))))
    },
    isBotAdmin: () => ctx.isAdmin(me)
  }
  return ctx
}
