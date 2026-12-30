// "Evil mode": while on, every incoming message gets an automatic reaction. Purely cosmetic —
// the reaction is visible to whoever sent the message, same as reacting by hand would be.
//
// NOTE for whoever reads this later: this intentionally does NOT touch read receipts/presence
// and does NOT change how antidelete (core-commands.js) or vv/vv2 (vv.js) behave. Those stay
// exactly as transparent, owner-toggleable features that work the same whether this is on or
// off. See the chat where this was built for why.
const EMOJI = ['👀', '❤️', '🔥', '😂', '😮', '👍', '✅']

export default [
  {
    commands: ['evilmode', 'evil'],
    category: 'settings',
    desc: 'Auto-react to every incoming message: evilmode on/off',
    owner: true,
    async run(ctx) {
      const value = ctx.q.toLowerCase()
      if (!['on', 'off'].includes(value)) {
        await ctx.reply(`${ctx.prefix}evilmode on|off (now ${ctx.store.get('evilmode') ? 'on' : 'off'})`)
        return
      }
      ctx.store.set('evilmode', value === 'on')
      await ctx.reply(value === 'on'
        ? '😈 Evil mode is on. Every incoming message now gets an automatic reaction.'
        : 'Evil mode is off.')
    }
  },
  {
    name: 'evil-events',
    async onMessage(ctx) {
      if (ctx.fromMe) return
      if (!ctx.store.get('evilmode')) return
      const emoji = EMOJI[Math.floor(Math.random() * EMOJI.length)]
      await ctx.react(emoji).catch(() => {})
    }
  }
]
