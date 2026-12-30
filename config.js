// AWAIS XMD — every setting lives here. No .env file is used.
// This file holds secrets, so keep the bot repository PRIVATE.

const base = {
  // This bot's own GitHub repository: every restart pulls its newest commit.
  update: { owner: 'erenxawais', repo: 'bot', branch: 'main', token: '' },

  server: {
    number: 1, //   ← change for every deployment: 1, 2, 3 … 100. Never reuse a number.
    name: '', //      empty = "Server <number>"
    maxUsers: 20 //   50 is the hard limit per server
  },

  // Upstash Redis (console.upstash.com → your database → REST API).
  // Use the SAME two values here and in Vercel.
  upstash: {
    url: 'https://set-starfish-170268.upstash.io', //      https://xxxx.upstash.io
    token: 'gQAAAAAAApkcAAIgcDIyYmVjNWIxZjEwMGE0M2UxOTgxOWI0MjU5Y2Q1NDQwMw'
  },

  bot: {
    name: 'AWAIS XMD',
    ownerName: 'Awais Zafar',
    ownerNumber: '923706491264', // your number, country code first
    prefix: '.',
    mode: 'private', //   private = only the linked user can run commands, public = everyone
    pairCode: 'AWAISXMD', // exactly 8 letters or numbers. '' = random code
    footer: '> _ᴘᴏᴡᴇʀᴇᴅ ʙʏ *ᴀᴡᴀɪs ᴛᴇᴄʜ x*_',
    banner: './banner.jpg'
  },

  links: {
    website: 'https://awaisxmd.vercel.app',
    github: 'https://github.com/erenxawais',
    channel: 'https://whatsapp.com/channel/0029Vb9SD7H6hENvNSE8QS1Y'
  },

  // First-run defaults only. After the first start, manage these in the admin panel.
  // They are shown to each user on the pairing page before pairing.
  follow: {
    channels: [
      { jid: '120363413161576587@newsletter', name: '「𝘼𝙒𝘼𝙄𝙎 𝜲𝙈𝘿」', link: 'https://whatsapp.com/channel/0029Vb9SD7H6hENvNSE8QS1Y' }
    ],
    group: { name: '', link: '' } // https://chat.whatsapp.com/XXXXXXXX
  },

  // Plugins are pulled from this GitHub repository and reload by themselves after you push.
  plugins: {
    owner: 'erenxawais',
    repo: 'bot',
    branch: 'main',
    folder: 'plugins',
    token: '', //        read-only token. Add one even for a public repo: GitHub allows
    //                   only 60 anonymous checks an hour for each IP address
    checkMinutes: 5
  },

  // Optional keys that plugins can read as ctx.config.keys.<name>
  keys: {
    gemini: '',
    groq: '',
    pollinations: '',
    nasa: '',
    youtubeCookies: '' // path to a cookies.txt file for yt-dlp
  },

  limits: {
    heavyJobs: 3, //       ffmpeg / yt-dlp jobs running at once
    mediaMB: 99, //        largest file the bot downloads
    commandsPer20s: 8 //   per person, in public mode
  },

  timing: {
    heartbeatSeconds: 60, // how often this server reports to the website
    syncMinutes: 10 //       safety re-sync; admin changes normally arrive instantly
  },

  logLevel: 'silent' // Baileys log level: silent, error, warn, info, debug
}

// config.local.js (not in git) overrides anything above, so updates keep your secrets
const local = await import('./config.local.js').then(m => m.default, e => {
  if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e
  return {}
})
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const merge = (a, b) => Object.fromEntries(Object.keys({ ...a, ...b }).map(k =>
  [k, isObject(a[k]) && isObject(b[k]) ? merge(a[k], b[k]) : k in b ? b[k] : a[k]]))

export default merge(base, local)
