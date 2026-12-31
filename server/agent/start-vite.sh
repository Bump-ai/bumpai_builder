#!/bin/sh
set -eu

echo "[Vite Agent Startup] Starting Node Agent..."

# Restores normally prepare dependencies before Vite starts. This fallback is
# deterministic and refuses archives that do not carry a package lock.
if [ ! -d "/app/node_modules" ]; then
    echo "[Vite Agent Startup] node_modules missing. Installing locked dependencies..."
    cd /app
    node /agent/dependency-fingerprint.js
    cd /agent
fi

exec node /agent/server.js
