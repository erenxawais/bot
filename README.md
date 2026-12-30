# AWAIS XMD: bot server

One copy of this folder is one server, with up to 50 users.
**Keep this repository private**: `config.js` holds your secrets.

## Set up on bot-hosting.net

1. Copy `config.local.example.js` to `config.local.js` and fill it in (it overrides `config.js`):
   * `server.number`: 1 to 100, **different on every server**
   * `upstash.url` and `upstash.token`: the same values as in Vercel
   * `plugins.token`: a GitHub fine-grained token with read-only **Contents** access to `botcmd` only
   * `bot.ownerNumber`: check that it is yours
2. Upload the files (never `node_modules`, `data` or `bin`).
3. Choose Node 22 or newer and set the startup file to `index.js`. The host runs `npm install`,
   which also fetches yt-dlp.
4. Start it. The console says `Server N (#N) is connected to the website.` and the server
   shows up on the website within a minute.

On a VPS or Termux: `bash install.sh`, then `npm start`. To pair from the console:
`node index.js 923001234567`.

## Automatic updates

Push this folder (top level, without `config.local.js`) to its own private repository and set
`update.owner`, `update.repo` and a read-only token in `config.local.js`. Every restart, the
`.restart` command or **Update and restart** in the admin panel then pulls the newest commit.
`data/`, `bin/` and `config.local.js` are never touched. Code with a syntax error is refused, and
a version that crashes three times in a row at start is rolled back.

## Good to know

* `data/` holds the linked accounts. Keep it when you update the bot's files.
* Watch memory in the admin panel. If a server runs short, lower `server.maxUsers`.
* `.speed` needs Python 3 on the host. `.ping` works everywhere.
* Built in: `.menu` `.ping` `.alive` `.premium` `.speed` `.jid` `.cjid` `.reload` `.mode`
  `.setprefix` `.join` `.news` `.unlink`. All other commands come from `botcmd`.

## Files

| File | Job |
| --- | --- |
| `index.js` | Pulls new code from GitHub, then runs the bot |
| `bot.js` | Pairing and WhatsApp sessions |
| `case.js` | Loads plugins from `botcmd`, with no restart needed |
| `config.js` | Every setting |
| `lib/` | Command handling, website link, media tools |
| `plugins/` | Optional local plugins |
| `speed.py` | Server speed test |

## Safety

* Anyone who has the Upstash token controls every server.
* Code in `botcmd` runs with full access to every linked account. Keep it private, turn on
  GitHub two-factor sign-in, and never paste plugins you have not read.
* WhatsApp does not allow unofficial clients, so linked numbers can be banned.

## Libraries

`npm audit` reports advisories (mostly denial of service from crafted input) in libraries underneath
`cheerio`, `link-preview-js` and `archiver`. The patched releases are new major versions that
those packages do not accept yet. **Do not run `npm audit fix --force`**: it downgrades Baileys
and breaks the bot.
