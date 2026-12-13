#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-3080}"

if [ ! -d "node_modules" ]; then
  echo "[TermOcean] Installing root dependencies..."
  npm install
fi

if [ -f "client/package.json" ] && [ ! -d "client/dist" ]; then
  echo "[TermOcean] Building frontend client..."
  if [ ! -d "client/node_modules" ]; then
    npm --prefix client install
  fi
  npm --prefix client run build
fi

echo "[TermOcean] Starting server on http://${HOST}:${PORT} ..."
exec node server/index.js
