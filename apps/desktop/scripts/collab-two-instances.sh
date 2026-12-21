#!/usr/bin/env bash
# Two OpenMarch windows on one computer, each with its own user data, and the collaboration
# referee they share (ADR 0026). See docs/collaboration/two-instance-demo.md.
#
#   apps/desktop/scripts/collab-two-instances.sh            # referee + instance A + instance B
#   KEEP_DATA=1 apps/desktop/scripts/collab-two-instances.sh # keep each instance's settings
#
# Instance A is `pnpm dev` (Vite and Electron, reloads on edits); instance B is a second Electron
# pointed at A's dev server. Ctrl+C stops all three.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
desktop="$(cd "$here/.." && pwd)"
root="$(cd "$desktop/../.." && pwd)"

REFEREE_HOST="${REFEREE_HOST:-127.0.0.1}"
REFEREE_PORT="${REFEREE_PORT:-8787}"
DEV_PORT="${DEV_PORT:-5199}"
DATA_ROOT="${DATA_ROOT:-${TMPDIR:-/tmp}/openmarch-collab-demo}"

children=()
# Stops a process and everything it started (pnpm, Vite, Electron and its helpers)
kill_tree() {
    local child
    for child in $(pgrep -P "$1" 2>/dev/null); do
        kill_tree "$child"
    done
    kill "$1" 2>/dev/null || true
}
cleanup() {
    for pid in "${children[@]}"; do
        kill_tree "$pid"
    done
    wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

wait_for_url() {
    local url="$1" what="$2"
    for _ in $(seq 1 120); do
        if curl -fs -o /dev/null "$url" 2>/dev/null; then
            return 0
        fi
        sleep 1
    done
    echo "error: $what didn't answer at $url" >&2
    exit 1
}

if [ -z "${KEEP_DATA:-}" ]; then
    rm -rf -- "$DATA_ROOT/a" "$DATA_ROOT/b"
fi
mkdir -p "$DATA_ROOT/a" "$DATA_ROOT/b"

# The referee: in memory, localhost only
if ! grep -q '"serve"' "$root/packages/collab/package.json"; then
    echo "error: @openmarch/collab has no \"serve\" script yet (the referee server)." >&2
    echo "Merge the referee's branch first, or start a referee on $REFEREE_HOST:$REFEREE_PORT yourself" >&2
    echo "and run this with REFEREE_RUNNING=1." >&2
    [ -n "${REFEREE_RUNNING:-}" ] || exit 1
fi
if [ -z "${REFEREE_RUNNING:-}" ]; then
    # `pnpm --filter @openmarch/collab serve` is `node dist/cli.js`; run directly to pass flags
    if [ ! -f "$root/packages/collab/dist/cli.js" ]; then
        echo "error: build the packages first: pnpm turbo run build --filter='./packages/*'" >&2
        exit 1
    fi
    node "$root/packages/collab/dist/cli.js" \
        --host "$REFEREE_HOST" --port "$REFEREE_PORT" &
    children+=($!)
fi

# Instance A: the dev server and the first window (what `pnpm dev` runs; `pnpm run dev -- --port`
# doesn't reach Vite)
(cd "$desktop" && export OPENMARCH_USER_DATA_DIR="$DATA_ROOT/a" &&
    pnpm run apply-styles && pnpm exec vite --port "$DEV_PORT" --strictPort) &
children+=($!)
wait_for_url "http://localhost:$DEV_PORT/" "the dev server"
# The main process is built once the dev server is up; give Electron's first start a moment
for _ in $(seq 1 60); do
    [ -f "$desktop/dist-electron/main/index.js" ] && break
    sleep 1
done
sleep 3

# Instance B: a second Electron on the same dev server
(cd "$desktop" && OPENMARCH_USER_DATA_DIR="$DATA_ROOT/b" \
    VITE_DEV_SERVER_URL="http://localhost:$DEV_PORT/" \
    pnpm exec electron .) &
children+=($!)

cat <<EOF

Two OpenMarch windows are starting:
  A: user data in $DATA_ROOT/a
  B: user data in $DATA_ROOT/b
Referee: http://$REFEREE_HOST:$REFEREE_PORT

In each window turn on Settings > Experimental > Collaboration (the server is
http://$REFEREE_HOST:$REFEREE_PORT by default). In A open a show and choose
File > Make Collaborative...; copy the invite link. In B choose File > Join Session...
(or Join Session... on the launch page) and paste it.

Ctrl+C stops everything.
EOF

wait
