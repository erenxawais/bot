// The few built-in commands the framework needs. Everything else comes from botcmd.
// A botcmd plugin with the same word replaces a built-in, unless `locked` is true.
import fs from 'node:fs'
import path from 'node:path'
import config from '../config.js'
import { ROOT, save, user } from './store.js'
import { botOwner, live, maxUsers, sessions } from './state.js'
import { inviteCode, log, sleep, uptime } from './util.js'
import { speedTest } from './tools.js'

const banner = () => {
  try { return fs.readFileSync(path.join(ROOT, config.bot.banner)) } catch { return null }
}

/** Follows the channels and joins the group the person agreed to. */
export async function followAndJoin(session, { channels = [], invite = null }) {
  const done = { followed: 0, joined: false }
  for (const jid of channels) {
    try {
      await session.sock.newsletterFollow(jid)
      done.followed++
    } catch (e) {
      log('follow', jid, e.message)
    }
    await session.sock.newsletterUnmute(jid).catch(() => {}) // notifications on
    await sleep(600)
  }
  if (invite) {
    try {
      await session.sock.groupAcceptInvite(invite)
      done.joined = true
    } catch (e) {
      log('group', e.message) // already a member, or the link was reset
    }
  }
  return done
}

export default [
  {
    commands: ['menu', 'help', 'commands'],
    category: 'general',
    desc: 'List all commands',
    async run(ctx) {
      const groups = {}
      for (const p of ctx.plugins.list) {
        const access = live.settings.access[p.name]
        if (access === 'off') continue
        if ((p.botOwner && !ctx.isBotOwner) || (p.owner && !ctx.isOwner)) continue
        const premium = access === 'premium' || (!access && p.premium)
        ;(groups[p.category] ||= []).push(`${ctx.prefix}${p.name}${premium ? ' ⭐' : ''}`)
      }
      const body = Object.keys(groups).sort()
        .map(c => `*${c.toUpperCase()}*\n${groups[c].sort().join('\n')}`).join('\n\n')
      const text = `*${config.bot.name}*\nUptime ${uptime()} · prefix ${ctx.prefix}\n\n${body}\n\n⭐ premium\n${config.links.website}\n\n${config.bot.footer}`
      const image = banner()
      if (image) await ctx.reply({ image, caption: text })
      else await ctx.reply(text)
    }
  },
  {
    commands: ['ping', 'speedping'],
    category: 'general',
    desc: 'Reply speed',
    async run(ctx) {
      const start = performance.now()
      await ctx.react('⚡')
      await ctx.reply(`Pong: ${Math.round(performance.now() - start)} ms`)
    }
  },
  {
    commands: ['alive', 'runtime', 'uptime', 'botinfo'],
    category: 'general',
    desc: 'Bot status',
    async run(ctx) {
      await ctx.reply(`*${config.bot.name}* is online\n${ctx.server.name}: ${sessions.size}/${maxUsers} users\nUptime ${uptime()}\nPlugins ${ctx.plugins.version.slice(0, 7)}`)
    }
  },
  {
    commands: ['premium', 'myplan'],
    category: 'general',
    desc: 'Your premium status',
    async run(ctx) {
      if (!ctx.isPremium) return ctx.reply(`You are on the free plan.\nFor premium, message wa.me/${botOwner}`)
      const until = Number(live.premium.get(ctx.senderNumber) || 0)
      await ctx.reply(`⭐ Premium is active${until ? ` until ${new Date(until).toISOString().slice(0, 10)}` : ' (lifetime)'}.`)
    }
  },
  {
    commands: ['speed', 'speedtest'],
    category: 'owner',
    botOwner: true,
    desc: 'Server internet speed',
    async run(ctx) {
      await ctx.react('⏳')
      const r = await speedTest()
      await ctx.reply(`Ping ${r.ping_ms} ms\nDownload ${r.download_mbps} Mbit/s\nUpload ${r.upload_mbps} Mbit/s`)
    }
  },
  {
    commands: ['jid'],
    category: 'general',
    desc: 'IDs of this chat',
    async run(ctx) {
      await ctx.reply(`Chat: ${ctx.chat}\nYou: ${ctx.sender}`)
    }
  },
  {
    commands: ['cjid', 'channeljid'],
    category: 'owner',
    botOwner: true,
    desc: 'Get a channel JID from its link',
    usage: '<channel link>',
    async run(ctx) {
      const code = ctx.q.match(/whatsapp\.com\/channel\/([A-Za-z0-9]+)/)?.[1]
      if (!code) return ctx.reply(`Send ${ctx.prefix}cjid https://whatsapp.com/channel/…`)
      const info = await ctx.sock.newsletterMetadata('invite', code)
      await ctx.reply(`${info?.name || info?.thread_metadata?.name?.text || 'Channel'}\n${info?.id}`)
    }
  },
  {
    commands: ['reload', 'update'],
    category: 'owner',
    botOwner: true,
    locked: true,
    desc: 'Pull the newest plugins',
    async run(ctx) {
      const r = await ctx.reload()
      await ctx.reply(`Plugins ${r.version.slice(0, 7)}: ${r.commands} command words, ${r.errors.length} errors${r.errors.length ? `\n${r.errors.join('\n').slice(0, 800)}` : ''}`)
    }
  },
  {
    commands: ['restart'],
    category: 'owner',
    botOwner: true,
    locked: true,
    desc: 'Pull the newest bot code and restart',
    async run(ctx) {
      await ctx.reply('Restarting with the newest code…')
      setTimeout(() => process.emit('axmd:restart'), 1500)
    }
  },
  {
    commands: ['mode'],
    category: 'settings',
    owner: true,
    desc: 'private or public',
    usage: 'private|public',
    async run(ctx) {
      const mode = ctx.q.toLowerCase()
      if (!['private', 'public'].includes(mode)) return ctx.reply(`Use ${ctx.prefix}mode private or ${ctx.prefix}mode public`)
      user(ctx.session.number).mode = mode
      save()
      await ctx.reply(`Mode is now ${mode}.`)
    }
  },
  {
    commands: ['setprefix'],
    category: 'settings',
    owner: true,
    desc: 'Change the command prefix',
    async run(ctx) {
      if (ctx.q.length !== 1 || /[\w\s]/.test(ctx.q)) return ctx.reply(`Send one symbol, for example ${ctx.prefix}setprefix !`)
      user(ctx.session.number).prefix = ctx.q
      save()
      await ctx.reply(`Prefix is now ${ctx.q}`)
    }
  },
  {
    commands: ['join', 'follow'],
    category: 'settings',
    owner: true,
    locked: true,
    desc: 'Follow our channels and join the updates group',
    async run(ctx) {
      const { channels, group } = live.settings
      const done = await followAndJoin(ctx.session, { channels: channels.map(c => c.jid), invite: inviteCode(group?.link) })
      await ctx.reply(`Followed ${done.followed} channel(s)${done.joined ? ' and joined the updates group' : ''}.`)
    }
  },
  {
    commands: ['news', 'announcements'],
    category: 'settings',
    owner: true,
    locked: true,
    desc: 'Turn announcements on or off',
    usage: 'on|off',
    async run(ctx) {
      const value = ctx.q.toLowerCase()
      if (!['on', 'off'].includes(value)) return ctx.reply(`Use ${ctx.prefix}news on or ${ctx.prefix}news off`)
      user(ctx.session.number).news = value === 'on'
      save()
      await ctx.reply(`Announcements are ${value}.`)
    }
  },
  {
    commands: ['unlink', 'logout'],
    category: 'settings',
    owner: true,
    locked: true,
    desc: 'Disconnect the bot and delete your data',
    async run(ctx) {
      if (ctx.q !== 'confirm') return ctx.reply(`This logs the bot out and deletes your data. Send ${ctx.prefix}unlink confirm`)
      await ctx.reply('Disconnected. Your session is being deleted.')
      await ctx.unlink()
    }
  }
]
