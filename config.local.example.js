// Copy to config.local.js and fill in. It overrides config.js, and updates never touch it.
export default {
  server: { number: 1 }, // different on every server
  upstash: { url: 'https://set-starfish-170268.upstash.io', token: 'gQAAAAAAApkcAAIgcDIyYmVjNWIxZjEwMGE0M2UxOTgxOWI0MjU5Y2Q1NDQwMw' },
  plugins: { token: '' },
  update: { owner: 'erenxawais', repo: 'bot', branch: 'main', token: '' } // this bot's own repository
}
