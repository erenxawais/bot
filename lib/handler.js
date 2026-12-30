// Every incoming event passes through here: access rules, then the plugin
import config from '../config.js'
import { loadPlugins, plugins } from '../case.js'
import { buildContext, sessionPrefs } from './context.js'
import { botOwner, live } from './state.js'
import { send } from './send.js'
import { log, rateLimit } from './util.js'

const failed = (where, e) => log('plugin', `${where}: ${e.message}`)

async function hooks(name, payload) {
  for (const plugin of plugins.hooks[name]) {
    try {
      if (await plugin[name](payload) === true) return true // true = handled, stop here
    } catch (e) {
      failed(`${plugin.name}.${name}`, e)
    }
  }
  return false
}

/** Returns a reason string when the sender may not use the plugin, '' to ignore silently, null to allow. */
export async function refusal(plugin, ctx) {
  const access = live.settings.access[plugin.name] || (plugin.premium ? 'premium' : 'everyone')
  if (plugin.botOwner && !ctx.isBotOwner) return ''
  if (!ctx.isOwner && !(plugin.botOwner && ctx.isBotOwner)) {
    if (sessionPrefs(ctx.session.number).mode !== 'public' || plugin.owner) return ''
    if (live.banned.has(ctx.senderNumber)) return ''
    if (!rateLimit(`cmd:${ctx.session.number}:${ctx.sender}`, config.limits.commandsPer20s, 20000)) return ''
  }
  if (access === 'off' && !ctx.isBotOwner && !plugin.locked) return 'This command is turned off right now.'
  if (access === 'premium' && !ctx.isPremium && !plugin.locked) return `⭐ This is a premium command.\nFor premium, message wa.me/${botOwner}`
  if ((plugin.group || plugin.admin || plugin.botAdmin) && !ctx.isGroup) return 'Use this command in a group.'
  if (plugin.admin && !ctx.isOwner && !await ctx.isAdmin()) return 'Only group admins can use this.'
  if (plugin.botAdmin && !await ctx.isBotAdmin()) return 'Make this account a group admin first.'
  if (plugin.cooldown && !ctx.isOwner && !rateLimit(`cd:${plugin.name}:${ctx.sender}`, 1, plugin.cooldown * 1000)) {
    return `Wait ${plugin.cooldown}s before using this again.`
  }
  return null
}

export async function onMessage(session, m, extra) {
  const chat = m.key?.remoteJid
  if (!m.message || !chat || chat.endsWith('@newsletter')) return
  const ctx = buildContext(session, m)
  if (!ctx) return
  Object.assign(ctx, extra, { plugins, reload: () => loadPlugins({ force: true }) })

  if (await hooks('onMessage', ctx)) return
  if (chat.endsWith('@broadcast') || !ctx.text.startsWith(ctx.prefix)) return

  const body = ctx.text.slice(ctx.prefix.length).trim()
  const word = body.split(/\s+/)[0]?.toLowerCase()
  const plugin = word && plugins.commands.get(word)
  if (!plugin) return

  ctx.command = word
  ctx.q = body.slice(word.length).trim()
  ctx.args = ctx.q ? ctx.q.split(/\s+/) : []

  try {
    const why = await refusal(plugin, ctx)
    if (why !== null) {
      if (why) await ctx.reply(why)
      return
    }
    await plugin.run(ctx)
  } catch (e) {
    failed(word, e)
    await ctx.reply(`❌ ${String(e.message).slice(0, 300)}`).catch(() => {})
  }
}

/** Connects one socket's events to the plugins. */
export function attach(sock, session, extra) {
  sock.ev.on('messages.upsert', ({ messages }) => {
    for (const m of messages) {
      if (Number(m.messageTimestamp) * 1000 < Date.now() - 120000) continue // old backlog
      const id = `${m.key.remoteJid}:${m.key.id}`
      if (!m.message || session.seen.has(id)) continue
      session.seen.add(id)
      if (session.seen.size > 1000) session.seen.delete(session.seen.values().next().value)
      onMessage(session, m, extra).catch(e => failed('message', e))
    }
  })
  sock.ev.on('groups.update', updates => updates.forEach(u => session.groups.delete(u.id)))
  sock.ev.on('group-participants.update', event => {
    session.groups.delete(event.id)
    hooks('onGroupParticipants', { sock, session, ...event, send: (jid, content) => send(session, jid, content) })
  })
  sock.ev.on('call', calls => {
    for (const call of calls) hooks('onCall', { sock, session, call })
  })
}

export const onConnect = session => hooks('onConnect', { sock: session.sock, session })
