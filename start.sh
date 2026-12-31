#!/bin/sh
set -e

if [ "$ROLE" = "runner_controller" ]; then
  echo "Starting BumpAI Runner V2 controller..."
  exec ./node_modules/.bin/tsx server/runner-controller.ts

elif [ "$ROLE" = "prewarm_worker" ]; then
  echo "🚀 Starting BumpAI Prewarm Worker..."
  
  # Start ONLY the dedicated prewarm worker script to bypass slow TS imports
  # and skip Next.js and the Proxy entirely.
  NODE_ENV=production ./node_modules/.bin/tsx server/prewarm-worker.ts &
  API_PID=$!
  
  shutdown() {
    echo "Shutting down Prewarm Worker..."
    kill $API_PID 2>/dev/null
    exit 0
  }

  trap shutdown TERM INT
  wait $API_PID

else
  echo "🚀 Starting BumpAI Production Services..."

  NEXT_PID=""
  API_PID=""
  PROXY_PID=""

  shutdown() {
    echo "Shutting down..."
    [ -n "$API_PID" ] && kill "$API_PID" 2>/dev/null || true
    # Keep PID 1 alive until the API has persisted generation interruption and
    # completed its bounded finalizers. Exiting the shell first kills that work.
    if [ -n "$API_PID" ]; then
      wait "$API_PID" 2>/dev/null || true
    fi
    [ -n "$PROXY_PID" ] && kill "$PROXY_PID" 2>/dev/null || true
    [ -n "$NEXT_PID" ] && kill "$NEXT_PID" 2>/dev/null || true
  }

  trap 'shutdown; exit 0' TERM INT

  wait_for_service() {
    service_name="$1"
    health_url="$2"
    service_pid="$3"
    max_attempts="${4:-90}"
    attempt=0

    until wget --quiet --output-document=/dev/null "$health_url"; do
      if ! kill -0 "$service_pid" 2>/dev/null; then
        echo "❌ $service_name exited before becoming healthy."
        shutdown
        exit 1
      fi

      attempt=$((attempt + 1))
      if [ "$attempt" -ge "$max_attempts" ]; then
        echo "❌ Timed out waiting for $service_name at $health_url."
        shutdown
        exit 1
      fi
      sleep 1
    done

    echo "✅ $service_name is ready."
  }

  # 1. Start Next.js (Background)
  echo "📦 Starting Next.js on port 3000..."
  ./node_modules/.bin/next start -p 3000 &
  NEXT_PID=$!

  # 2. Start Express API (Background)
  echo "🔌 Starting Express API on port 3001..."
  NODE_ENV=production node --import tsx server/server.ts &
  API_PID=$!

  # Do not expose the pod's proxy until both upstreams can accept traffic.
  # A fixed sleep caused authorized preview requests to be forwarded to a
  # closed Express port during deployments.
  echo "⏳ Waiting for application services to become healthy..."
  wait_for_service "Next.js" "http://127.0.0.1:3000/" "$NEXT_PID"
  wait_for_service "Express API" "http://127.0.0.1:3001/api/internal/health" "$API_PID"

  # 3. Start the Traffic Cop (Foreground)
  echo "🚦 Starting Proxy on port 8080..."
  ./node_modules/.bin/tsx server/prod-proxy.ts &
  PROXY_PID=$!

  # Keep the container alive. Kubernetes probes /healthz through this proxy
  # and will remove/restart the pod if either upstream stops responding.
  if wait "$PROXY_PID"; then
    proxy_status=0
  else
    proxy_status=$?
  fi
  shutdown
  exit "$proxy_status"
fi
