// menu / help / list
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT } from '../lib/store.js'
import { live } from '../lib/state.js'
import { uptime } from '../lib/util.js'

const mono = s => s.replace(/[A-Za-z0-9]/g, c => String.fromCodePoint(c.charCodeAt(0) + (c <= '9' ? 0x1d7f6 - 48 : c <= 'Z' ? 0x1d670 - 65 : 0x1d68a - 97)))
const CAPS = 'ᴀʙᴄᴅᴇғɢʜɪᴊᴋʟᴍɴᴏᴘǫʀsᴛᴜᴠᴡxʏᴢ'
const smallcaps = s => s.replace(/[a-z]/g, c => CAPS[c.charCodeAt(0) - 97])

const visible = ctx => ctx.plugins.list
  .filter(p => !((p.botOwner && !ctx.isBotOwner) || (p.owner && !ctx.isOwner)))
  .sort((a, b) => a.name.localeCompare(b.name))
const label = p => mono(p.name.toUpperCase()) + (live.settings.access[p.name] === 'off' ? ' [disabled]' : '')

function header(ctx) {
  const now = new Date()
  const mb = n => Math.round(n / 1048576)
  const rows = {
    Prefix: ctx.prefix, User: ctx.pushName, Time: now.toLocaleTimeString('en-US'),
    Day: now.toLocaleDateString('en', { weekday: 'long' }), Date: now.toLocaleDateString('en-GB'),
    Version: '2.0.0', Plugins: ctx.plugins.list.length, Ram: `${mb(os.totalmem() - os.freemem())}/${mb(os.totalmem())} MB`,
    Uptime: uptime(), Platform: os.platform()
  }
  const body = Object.entries(rows).map(([k, v]) => `┃❃│ ${k} : ${v}`).join('\n')
  return `\`\`\`╭═══ ${ctx.config.bot.name} ═══⊷\n┃❃╭──────────────\n${body}\n┃❃╰───────────────\n╰═════════════════⊷\`\`\``
}

async function sendMenu(ctx, text) {
  const { bot, follow } = ctx.config
  const channel = follow.channels[0]
  const caption = `${text}\n\n${bot.footer}`
  let image
  try { image = fs.readFileSync(path.join(ROOT, bot.banner)) } catch {}
  const contextInfo = {
    isForwarded: true, forwardingScore: 999,
    ...(channel ? { forwardedNewsletterMessageInfo: { newsletterJid: channel.jid, newsletterName: '「𝘼𝙒𝘼𝙄𝙎 𝜲𝙈𝘿」', serverMessageId: 1 } } : {}),
    externalAdReply: {
      title: bot.name,
      body: 'Search on web',
      mediaType: 1,
      renderLargerThumbnail: false,
      showAdAttribution: true,
      sourceUrl: 'https://awaisxmd.vercel.app/',
      ...(image ? { thumbnail: image } : {})
    }
  }
  await ctx.reply(image ? { image, caption, contextInfo } : { text: caption, contextInfo })
}

export default [
  {
    commands: ['menu', 'commands'], category: 'general', desc: 'Commands by category',
    async run(ctx) {
      const groups = {}
      for (const p of visible(ctx)) (groups[p.category.toLowerCase()] ||= []).push(label(p))
      const wanted = ctx.q.toLowerCase()
      const keys = Object.hasOwn(groups, wanted) ? [wanted] : Object.keys(groups).sort()
      const body = keys.map(k => ` ╭─❏ ${smallcaps(k)} ❏\n${groups[k].map(n => ` │ ${n}`).join('\n')}\n ╰─────────────────`).join('\n')
      await sendMenu(ctx, `${header(ctx)}\n${body}`)
    }
  },
  {
    commands: ['help'], category: 'general', desc: 'Numbered command list',
    async run(ctx) {
      const all = visible(ctx)
      const width = String(all.length).length
      await sendMenu(ctx, `${header(ctx)}\n╭────────────────\n${all.map((p, i) => `│ ${String(i + 1).padEnd(width)} ${label(p)}`).join('\n')}\n╰────────────────`)
    }
  },
  {
    commands: ['list'], category: 'general', desc: 'Commands with descriptions',
    async run(ctx) {
      await ctx.reply(visible(ctx).map(p => `- *${p.name}*\n${p.desc}`).join('\n\n'))
    }
  }
]
