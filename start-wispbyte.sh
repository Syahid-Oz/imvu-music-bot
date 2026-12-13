#!/usr/bin/env bash
# Startup script for Wispbyte (and other panels without SSH).
# Set this as the startup command:
#   bash /home/container/start-wispbyte.sh
set -euo pipefail
cd /home/container

export NODE_ENV=production

echo "[start] Installing npm packages..."
/usr/local/bin/npm install --no-audit --no-fund

echo "[start] Building TypeScript..."
/usr/local/bin/npm run build

echo "[start] Starting the assistant on port ${SERVER_PORT:-${PORT:-3000}}..."
exec /usr/local/bin/node /home/container/dist/index.js
