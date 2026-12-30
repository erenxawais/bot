// Runtime state shared by the whole bot
import config from '../config.js'
import { cache, save } from './store.js'
import { digits } from './util.js'

/** number -> live WhatsApp session */
export const sessions = new Map()

export const serverId = Math.trunc(Number(config.server.number))
export const serverName = config.server.name || `Server ${serverId}`
export const maxUsers = Math.min(50, Math.max(1, Number(config.server.maxUsers) || 50))
export const botOwner = digits(config.bot.ownerNumber)

export const defaultSettings = () => ({
  maintenance: false,
  notice: '',
  access: {}, // command name -> 'everyone' | 'premium' | 'off'
  channels: config.follow.channels,
  group: config.follow.group
})

// Last copy received from the website, so restarts work even if Upstash is down
export const live = {
  settings: { ...defaultSettings(), ...cache.settings },
  premium: new Map(Object.entries(cache.premium || {})),
  banned: new Set(cache.banned || []),
  announcements: cache.announcements || []
}

export function applyRemote({ settings, premium, banned, announcements }) {
  if (settings) live.settings = { ...defaultSettings(), ...settings }
  if (premium) live.premium = new Map(Object.entries(premium))
  if (banned) live.banned = new Set(banned)
  if (announcements) live.announcements = announcements
  Object.assign(cache, {
    settings: live.settings,
    premium: Object.fromEntries(live.premium),
    banned: [...live.banned],
    announcements: live.announcements
  })
  save()
}

export function isPremium(number) {
  if (!number) return false
  if (number === botOwner) return true
  if (!live.premium.has(number)) return false
  const until = Number(live.premium.get(number))
  return until === 0 || until > Date.now() // 0 = lifetime
}
