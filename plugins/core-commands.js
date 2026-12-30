// Core commands for this bot (yt-dlp, ffmpeg, per-user settings)
import QRCode from 'qrcode'
import { user } from '../lib/store.js'
import { rateLimit } from '../lib/util.js'

const seen = new Map() // recent messages, for anti-delete
const need = (value, message) => { if (!value) throw new Error(message); return value }
const media = (ctx, ...kinds) => {
  const found = [ctx.quoted?.media, ctx.media].find(x => x && kinds.includes(x.kind))
  return need(found, `Reply to ${kinds.join(' or ')}.`)
}
const input = ctx => ctx.q || ctx.quoted?.text || ''
const linkIn = text => text.match(/https?:\/\/\S+/)?.[0]
const cmd = (words, category, desc, run, extra) => ({ commands: words.split(' '), category, desc, run, ...extra })

const download = (type, search) => async ctx => {
  const text = input(ctx)
  let url = linkIn(text)
  if (!url && search && text) url = (await ctx.tools.ytSearch(text, 1))[0]?.url
  need(url, `${ctx.prefix}${ctx.command} <${search ? 'name or link' : 'link'}>`)
  await ctx.react('⏳')
  const { buffer, ext, title } = await ctx.tools.ytDownload(url, { type })
  if (type === 'audio') return ctx.reply({ audio: buffer, mimetype: 'audio/mpeg' })
  if (['mp4', 'mkv', 'webm', 'mov'].includes(ext)) return ctx.reply({ video: buffer, caption: title })
  return ctx.reply({ document: buffer, mimetype: 'application/octet-stream', fileName: `${title}.${ext}` })
}

const effect = filter => async ctx => {
  const file = media(ctx, 'audio', 'video')
  const args = ['-vn', ...(filter ? ['-af', filter] : [])]
  const audio = await ctx.tools.convert(await file.download(), { from: 'tmp', to: 'mp3', args })
  await ctx.reply({ audio, mimetype: 'audio/mpeg' })
}

const video = async (ctx, file, args) => ctx.reply({ video: await ctx.tools.convert(await file.download(), { from: 'tmp', to: 'mp4', args }) })
const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac']

const toggle = (key, perChat) => async ctx => {
  const slot = perChat ? `${key}:${ctx.chat}` : key
  const value = ctx.q.toLowerCase()
  if (!['on', 'off'].includes(value)) return ctx.reply(`${ctx.prefix}${key} on|off (now ${ctx.store.get(slot) ? 'on' : 'off'})`)
  ctx.store.set(slot, value === 'on')
  await ctx.reply(`${key} is ${value}.`)
}

const greeting = key => async ctx => {
  if (!ctx.q) return ctx.reply(`${ctx.prefix}${key} Hello @user   |   ${ctx.prefix}${key} off`)
  ctx.store.set(`${key}:${ctx.chat}`, ctx.q === 'off' ? '' : ctx.q)
  await ctx.reply(`${key} ${ctx.q === 'off' ? 'turned off' : 'saved'}.`)
}

const target = ctx => need(ctx.mentions[0] || ctx.quoted?.sender, 'Reply to or mention someone.')
const admin = { group: true, admin: true }
const botAdmin = { ...admin, botAdmin: true }
const owner = { owner: true }

export default [
  cmd('song yta play', 'download', 'Song by name or link', download('audio', true), { cooldown: 15 }),
  cmd('video ytv ytmp4', 'download', 'Video by name or link', download('video', true), { cooldown: 15 }),
  cmd('insta instagram fb facebook tiktok twitter pinterest reddit', 'download', 'Social media video from a link', download('video'), { cooldown: 15 }),
  cmd('yts ytsearch', 'download', 'Search YouTube', async ctx => {
    const list = await ctx.tools.ytSearch(need(ctx.q, 'Send a search term.'), 8)
    await ctx.reply(list.map((v, i) => `${i + 1}. *${v.title}*\n${v.author}\n${v.url}`).join('\n\n') || 'Nothing found.')
  }),

  cmd('mp3 toaudio', 'media', 'Video or voice to MP3', effect()),
  cmd('bass', 'media', 'Boost bass', effect('bass=g=15')),
  cmd('treble', 'media', 'Boost treble', effect('treble=g=10')),
  cmd('pitch', 'media', 'Higher pitch', effect('aresample=44100,asetrate=55125,aresample=44100')),
  cmd('low', 'media', 'Lower pitch', effect('aresample=44100,asetrate=35280,aresample=44100')),
  cmd('areverse', 'media', 'Reverse audio', effect('areverse')),
  cmd('trim cut', 'media', 'Cut: .trim 5,20', async ctx => {
    const [, from, to] = need(ctx.q.match(/^(\d+)\s*[,; ]\s*(\d+)$/), `${ctx.prefix}trim 5,20`)
    const file = media(ctx, 'audio', 'video')
    const range = ['-ss', from, '-to', to]
    if (file.kind === 'video') return video(ctx, file, [...range, ...H264])
    await ctx.reply({ audio: await ctx.tools.convert(await file.download(), { from: 'tmp', to: 'mp3', args: range }), mimetype: 'audio/mpeg' })
  }),
  cmd('compress', 'media', 'Smaller video', ctx => video(ctx, media(ctx, 'video'), [...H264, '-crf', '32'])),
  cmd('rotate', 'media', 'Rotate video: left, right, flip', ctx => video(ctx, media(ctx, 'video'), ['-vf', { left: 'transpose=2', flip: 'hflip' }[ctx.q] || 'transpose=1', ...H264])),
  cmd('black', 'media', 'Audio to black video', ctx => video(ctx, media(ctx, 'audio'), ['-f', 'lavfi', '-i', 'color=c=black:s=640x360', '-map', '1:v', '-map', '0:a', '-shortest', ...H264])),
  cmd('photo toimg', 'media', 'Sticker to photo', async ctx => {
    const sticker = await media(ctx, 'sticker').download()
    const { default: sharp } = await import('sharp') // loaded late: it may not install on Termux
    await ctx.reply({ image: await sharp(sticker).png().toBuffer() })
  }),

  cmd('weather', 'tools', 'Weather for a city', async ctx => ctx.reply((await ctx.tools.fetchText(`https://wttr.in/${encodeURIComponent(need(ctx.q, 'Send a city.'))}?format=4`)).trim())),
  cmd('qr', 'tools', 'Make a QR code', async ctx => ctx.reply({ image: await QRCode.toBuffer(need(input(ctx), 'Send some text.'), { width: 600 }) })),
  cmd('url upload', 'tools', 'Upload media, get a public link', async ctx => {
    const file = media(ctx, 'image', 'video', 'audio', 'document', 'sticker')
    const body = new FormData()
    body.append('reqtype', 'fileupload')
    body.append('fileToUpload', new Blob([await file.download()], { type: file.mime }), `file.${file.mime.split('/')[1]?.split(';')[0] || 'bin'}`)
    await ctx.reply(await ctx.tools.fetchText('https://catbox.moe/user/api.php', { method: 'POST', body, timeout: 120000 }))
  }),
  cmd('reminder remind', 'tools', 'Remind: .reminder 10m tea', async ctx => {
    const [, n, unit, note] = need(ctx.q.match(/^(\d+)\s*([mh])\s+(.+)/s), `${ctx.prefix}reminder 10m drink water`)
    const wait = n * (unit === 'h' ? 3600000 : 60000)
    need(wait <= 86400000, 'At most 24 hours.')
    setTimeout(() => ctx.reply(`⏰ ${note}`).catch(() => {}), wait).unref()
    await ctx.reply('Reminder set (lost if the bot restarts).')
  }),
  cmd('delete dlt', 'tools', 'Delete the replied message', ctx => ctx.send({ delete: need(ctx.quoted, 'Reply to a message.').key }), owner),
  cmd('ison', 'tools', 'Is a number on WhatsApp?', async ctx => {
    const [found] = await ctx.sock.onWhatsApp(need(ctx.q.replace(/\D/g, ''), 'Send a number.'))
    await ctx.reply(found?.exists ? 'On WhatsApp ✅' : 'Not on WhatsApp ❌')
  }, owner),

  cmd('tag hidetag', 'group', 'Message that notifies everyone', async ctx => {
    const meta = await ctx.groupMetadata()
    await ctx.send({ text: input(ctx) || '@all', mentions: meta.participants.map(p => p.id) })
  }, admin),
  cmd('mute', 'group', 'Only admins can send', ctx => ctx.sock.groupSettingUpdate(ctx.chat, 'announcement'), botAdmin),
  cmd('unmute', 'group', 'Everyone can send', ctx => ctx.sock.groupSettingUpdate(ctx.chat, 'not_announcement'), botAdmin),
  cmd('gpp', 'group', 'Set group photo', async ctx => ctx.sock.updateProfilePicture(ctx.chat, await media(ctx, 'image').download()), botAdmin),
  cmd('warn', 'group', 'Warn; removed at 3', async ctx => {
    const who = target(ctx)
    need(!await ctx.isAdmin([who]), 'Admins cannot be warned.')
    const slot = `warn:${ctx.chat}:${who}`
    const count = ctx.q.startsWith('reset') ? 0 : ctx.store.get(slot, 0) + 1
    ctx.store.set(slot, count % 3)
    await ctx.send({ text: `@${who.split('@')[0]}: ${count}/3 warnings`, mentions: [who] })
    if (count === 3) await ctx.sock.groupParticipantsUpdate(ctx.chat, [who], 'remove')
  }, botAdmin),
  cmd('antilink', 'group', 'Delete links from members', toggle('antilink', true), botAdmin),
  cmd('antiword', 'group', 'Delete bad words: .antiword a,b | off', async ctx => {
    need(ctx.q, `${ctx.prefix}antiword word1,word2 | off`)
    ctx.store.set(`antiword:${ctx.chat}`, ctx.q === 'off' ? [] : ctx.q.toLowerCase().split(',').map(w => w.trim()).filter(Boolean))
    await ctx.reply('Saved.')
  }, botAdmin),
  cmd('welcome', 'group', 'Welcome message', greeting('welcome'), admin),
  cmd('goodbye', 'group', 'Goodbye message', greeting('goodbye'), admin),
  cmd('filter', 'group', 'Auto reply: .filter hi | hello', async ctx => {
    const [word, ...rest] = ctx.q.split('|').map(s => s.trim())
    need(word && rest.length, `${ctx.prefix}filter hi | hello`)
    ctx.store.set(`filters:${ctx.chat}`, { ...ctx.store.get(`filters:${ctx.chat}`), [word.toLowerCase()]: rest.join('|') })
    await ctx.reply('Filter saved.')
  }, owner),
  cmd('stop', 'group', 'Remove a filter', async ctx => {
    const all = { ...ctx.store.get(`filters:${ctx.chat}`) }
    delete all[ctx.q.toLowerCase()]
    ctx.store.set(`filters:${ctx.chat}`, all)
    await ctx.reply('Filter removed.')
  }, owner),

  cmd('afk', 'settings', 'Away message', async ctx => { ctx.store.set('afk', ctx.q || 'I am away.'); await ctx.reply('AFK is on. Send any message to turn it off.') }, owner),
  cmd('antidelete', 'settings', 'Deleted messages go to your own chat', toggle('antidelete'), owner),
  cmd('anticall', 'settings', 'Reject calls', toggle('anticall'), owner),
  cmd('autostatus', 'settings', 'View statuses automatically', toggle('autostatus'), owner),

  {
    name: 'core-events',
    async onMessage(ctx) {
      const { m, chat, store, session } = ctx
      if (session.messages.has(m.key.id)) return // sent by the bot itself
      if (chat === 'status@broadcast') {
        if (!ctx.fromMe && store.get('autostatus')) await ctx.sock.readMessages([m.key])
        return
      }
      const protocol = m.message.protocolMessage
      if (protocol) {
        const old = protocol.type === 0 && seen.get(`${session.number}:${protocol.key?.id}`)
        if (old && !old.key.fromMe && !ctx.fromMe && store.get('antidelete')) {
          await ctx.sendTo(ctx.me[0], { text: `🗑️ Deleted message from ${old.pushName || 'unknown'}` })
          await ctx.sendTo(ctx.me[0], { forward: old })
        }
        return
      }
      seen.set(`${session.number}:${m.key.id}`, m)
      if (seen.size > 3000) seen.delete(seen.keys().next().value)

      const away = store.get('afk')
      if (ctx.fromMe) {
        if (away && !ctx.text.startsWith(ctx.prefix)) store.del('afk')
        return
      }
      if (away && (!ctx.isGroup || ctx.mentions.some(j => ctx.me.includes(j))) && rateLimit(`afk:${session.number}:${chat}`, 1, 60000)) {
        await ctx.reply(`💤 ${away}`)
      }
      const text = ctx.text.toLowerCase()
      const banned = (store.get(`antilink:${chat}`) && /https?:\/\/|chat\.whatsapp\.com|wa\.me\//.test(text)) ||
        store.get(`antiword:${chat}`, []).some(w => text.includes(w))
      if (ctx.isGroup && banned && !await ctx.isAdmin() && await ctx.isBotAdmin()) {
        await ctx.send({ delete: m.key })
        return true
      }
      const filters = store.get(`filters:${chat}`)
      if (filters && Object.hasOwn(filters, text)) await ctx.reply(filters[text])
    },
    async onCall({ session, call }) {
      if (call.status === 'offer' && user(session.number).data?.anticall) await session.sock.rejectCall(call.id, call.from)
    },
    async onGroupParticipants({ session, id, action, participants, send }) {
      const key = { add: 'welcome', remove: 'goodbye' }[action]
      const text = key && user(session.number).data?.[`${key}:${id}`]
      if (!text) return
      for (const p of participants) {
        const jid = typeof p === 'string' ? p : p.id
        await send(id, { text: text.replaceAll('@user', `@${jid.split('@')[0]}`), mentions: [jid] })
      }
    }
  }
]
