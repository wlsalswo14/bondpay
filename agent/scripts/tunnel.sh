#!/usr/bin/env bash
# Exposes the local BondPay demo (web + API on one port) through a free Cloudflare quick tunnel.
# Usage: bash scripts/tunnel.sh [port]     (start `npm run demo` first)
# Note: the tunnel URL changes every time; outgoing HSP calls still leave from this machine's IP.
set -euo pipefail
PORT="${1:-${PORT:-8787}}"
if ! command -v cloudflared >/dev/null 2>&1; then
  echo "cloudflared not found in PATH" >&2
  exit 1
fi
if ! curl -fsS "http://localhost:${PORT}/api/health" >/dev/null 2>&1; then
  echo "warning: nothing answers on http://localhost:${PORT}/api/health — start 'npm run demo' first" >&2
fi
LOG="$(mktemp -t bondpay-tunnel.XXXXXX)"
echo "starting cloudflared quick tunnel → http://localhost:${PORT} (log: ${LOG})"
cloudflared tunnel --no-autoupdate --url "http://localhost:${PORT}" >"${LOG}" 2>&1 &
PID=$!
trap 'kill ${PID} 2>/dev/null || true' INT TERM EXIT
for _ in $(seq 1 60); do
  URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "${LOG}" | head -n1 || true)"
  if [ -n "${URL}" ]; then
    echo ""
    echo "  BondPay demo:  ${URL}"
    echo "  Try It:        ${URL}/#try"
    echo "  Verify It:     ${URL}/#verify"
    echo "  API status:    ${URL}/api/status"
    echo ""
    echo "Ctrl+C to stop."
    wait ${PID}
    exit 0
  fi
  if ! kill -0 ${PID} 2>/dev/null; then
    echo "cloudflared exited:" >&2
    cat "${LOG}" >&2
    exit 1
  fi
  sleep 1
done
echo "no tunnel URL after 60s; see ${LOG}" >&2
exit 1
