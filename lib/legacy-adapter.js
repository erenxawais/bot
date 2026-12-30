// Adapts the command modules below (each written against a {name, description, aliases,
// run(ctx)} shape) into this bot's native plugin shape ({commands, desc, run(ctx)}), so every
// file in plugins/ is a plain, independently loaded plugin — no nested loader, no nested folder.
import pino from 'pino'

const logger = pino({ level: 'silent' })

// Names already provided by core-commands.js / menu.js / the framework itself: never let one
// of these modules claim them, so the built-in version always wins.
const BUILTIN_SKIP = new Set('menu help list owner alive ping jid fb twitter instagram ytmp4 tiktok play2 video ytsearch welcome goodbye antidel antidelete antiedit banchecker pollres'.split(' '))

/** Builds the ctx shape these command modules expect, from this bot's native ctx. */
function adaptLegacyContext(ctx) {
  const { m, config } = ctx
  const send = (content, options) => ctx.send(content, options === true ? { quoted: m } : options || {})
  return {
    sock: ctx.sock, msg: m, jid: ctx.chat, senderJid: ctx.sender, text: ctx.text.slice(ctx.prefix.length).trim(),
    command: ctx.command, commandName: ctx.command, args: ctx.q, owner: ctx.isOwner,
    sessionId: ctx.session.number, connectionOpen: true, logger,
    config: {
      name: config.bot.name, version: '2.0.0', prefix: ctx.prefix, ownerName: config.bot.ownerName,
      ownerNumber: ctx.session.number, ownerNumbers: [ctx.session.number], botUrl: config.links.website, imageUrl: ''
    },
    send,
    sendPlain: (value, quoted = true) => send(value, quoted),
    reply: (content, o = {}) => send(content, o === false || o.quoted === false ? {} : { ...o, quoted: o.quoted || m }),
    react: emoji => ctx.react(emoji)
  }
}

/**
 * Converts one file's default export (a single command object or an array of them, in the
 * {name, aliases, description, category, run} shape) into this bot's native plugin array.
 */
export function exportLegacyCommands(list, { ownerOnly = false } = {}) {
  const taken = new Set(BUILTIN_SKIP)
  const out = []
  for (const c of [list].flat()) {
    const name = c.name === 'news' ? 'headlines' : c.name.toLowerCase() // .news already toggles announcements
    if (taken.has(name)) continue
    const words = [name, ...(c.aliases || []).filter(a => a !== 'news')].map(w => w.toLowerCase()).filter(w => !/\s/.test(w) && !taken.has(w))
    if (!words.length) continue
    words.forEach(w => taken.add(w))
    out.push({ name, commands: words, category: (c.category || 'misc').toLowerCase(), desc: c.description || '', owner: ownerOnly, run: ctx => c.run(adaptLegacyContext(ctx)) })
  }
  return out
}
