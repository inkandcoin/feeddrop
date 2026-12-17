#!/usr/bin/env bash
# Start a throwaway local Node server, initialize an admin, run the full HTTP smoke flow, then clean up.
set -euo pipefail
cd "$(dirname "$0")/.."

ROOT="$(mktemp -d)"
PORT="${FD_SMOKE_PORT:-18790}"
PASSWORD="smoke-pass-12345"
LOG="$(mktemp)"

npm run build >/dev/null
node --disable-warning=ExperimentalWarning dist/src/cli.js --root "$ROOT" user set admin --password "$PASSWORD" >/dev/null
node --disable-warning=ExperimentalWarning dist/src/cli.js --root "$ROOT" serve --host 127.0.0.1 --port "$PORT" >"$LOG" 2>&1 &
PID=$!
cleanup() {
  kill "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
  rm -rf "$ROOT" "$LOG"
}
trap cleanup EXIT

for _ in $(seq 1 50); do
  if curl -fsS -m 2 "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done

if ! curl -fsS -m 2 "http://127.0.0.1:${PORT}/healthz" >/dev/null 2>&1; then
  echo "Node server failed to start on port ${PORT}" >&2
  cat "$LOG" >&2
  exit 1
fi

node scripts/smoke.mjs --base "http://127.0.0.1:${PORT}" --user admin --password "$PASSWORD"
