#!/usr/bin/env bash
# One-step setup for a VPS (Debian/Ubuntu, Fedora, Alpine) or Termux.
# Panel hosts such as bot-hosting.net do not need this: they run `npm install` themselves.
set -euo pipefail
cd "$(dirname "$0")"
SUDO=""
[ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null && SUDO="sudo"

if command -v pkg >/dev/null && [ -n "${PREFIX:-}" ]; then
  pkg update -y && pkg install -y nodejs ffmpeg imagemagick wget python yt-dlp yarn
elif command -v apt-get >/dev/null; then
  $SUDO apt-get update
  $SUDO apt-get install -y ffmpeg imagemagick wget python3 ca-certificates curl
elif command -v dnf >/dev/null; then
  $SUDO dnf install -y ffmpeg-free ImageMagick wget python3
elif command -v apk >/dev/null; then
  $SUDO apk add --no-cache ffmpeg imagemagick wget python3
fi

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  echo "Node.js 22 or newer is required: https://nodejs.org" >&2
  exit 1
fi

npm install
echo "Done. Edit config.js, then run: npm start"
