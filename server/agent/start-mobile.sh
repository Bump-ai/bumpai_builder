#!/bin/sh
# start-mobile.sh

echo "[Mobile Agent Startup] Starting Node Agent..."

# If node_modules is missing from the user app directory, install it now.
# This ensures cold-boots work even if the GCS zip excludes node_modules.
if [ ! -d "/app/node_modules" ]; then
    echo "[Mobile Agent Startup] 📱 node_modules missing. Running standard npm install..."
    cd /app
    npm install --no-audit --no-fund
    cd /agent
fi

# Replace the shell process with the Node application to ensure signals (like SIGTERM) are handled correctly
exec node /agent/server.js
