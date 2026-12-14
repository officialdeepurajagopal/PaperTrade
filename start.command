#!/bin/bash
# Double-click to start Irish Paper Desk. Close this window (or press Ctrl+C) to stop it.
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$PATH"
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install Node 22.13+ from https://nodejs.org (LTS), then double-click start.command again."
  read -n 1 -s -r -p "Press any key to close."; exit 1
fi
MAJOR=$(node -p 'process.versions.node.split(".")[0]'); MINOR=$(node -p 'process.versions.node.split(".")[1]')
if [ "$MAJOR" -lt 22 ] || { [ "$MAJOR" -eq 22 ] && [ "$MINOR" -lt 13 ]; }; then
  echo "Node $(node -v) is too old. Install Node 22.13+ from https://nodejs.org, then try again."
  read -n 1 -s -r -p "Press any key to close."; exit 1
fi
echo "Using Node $(node -v)"
[ -d node_modules/express ] || npm install
[ -f .env ] || cp .env.example .env
( sleep 2; open "http://127.0.0.1:3000" ) &
npm start
