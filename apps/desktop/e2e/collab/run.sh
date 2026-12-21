#!/usr/bin/env bash
# cspell:ignore nolisten
# Runs two-instances.mjs headless in Docker: Xvfb two windows wide, the referee inside the
# container, the screen recorded. See README.md beside this file.
#
#   apps/desktop/e2e/collab/run.sh <out-dir> [memory|wrangler] [--no-build]
#
# Needs a Docker image with Node 24, Xvfb, ffmpeg and Electron's libraries (OM_E2E_IMAGE, default
# `openmarch-e2e`, the image the om-capture toolkit builds). Passes the NVIDIA GPU in when
# `nvidia-smi` works (GPU=0 forces software rendering). Extra environment: DOTS (the show A opens),
# STEPS, WIN (one window, default 1280x880).
set -euo pipefail

out="${1:?usage: run.sh <out-dir> [memory|wrangler] [--no-build]}"
referee="${2:-memory}"
no_build="${3:-}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
desktop="$(cd "$here/../.." && pwd)"
repo="$(cd "$desktop/../.." && pwd)"
common="$(cd "$repo" && cd "$(git rev-parse --git-common-dir)/.." && pwd)"
image="${OM_E2E_IMAGE:-openmarch-e2e}"
win="${WIN:-1280x880}"
w="${win%x*}"
h="${win#*x}"

mkdir -p "$out"
out="$(cd "$out" && pwd)"

if [ "$no_build" != "--no-build" ]; then
    echo ">> building packages and the desktop app (log: $out/build.log)"
    (cd "$repo" && pnpm turbo run build --filter="@openmarch/desktop^..." --filter='./packages/*' \
        && cd apps/desktop && pnpm run build) >"$out/build.log" 2>&1 \
        || { tail -25 "$out/build.log"; exit 1; }
fi

gpu=()
if [ "${GPU:-1}" != 0 ] && nvidia-smi -L >/dev/null 2>&1; then
    gpu=(--device nvidia.com/gpu=all -e NVIDIA_DRIVER_CAPABILITIES=all -e OM_GPU=1)
fi
mounts=(-v "$repo:$repo" -v "$out:$out")
[ "$common" != "$repo" ] && mounts+=(-v "$common:$common")
dots=()
if [ -n "${DOTS:-}" ]; then
    cp "$DOTS" "$out/input.dots"
    dots=(-e DOTS="$out/input.dots")
fi

docker run --rm --init --shm-size=2g --user "$(id -u):$(id -g)" -e HOME=/tmp "${gpu[@]}" \
    "${mounts[@]}" "${dots[@]}" -e OUT="$out" -e REFEREE="$referee" -e RECORD=1 \
    -e STEPS="${STEPS:-all}" -e WIN="$win" -e VITE_PUBLIC_PLAYWRIGHT_SESSION=true \
    -w "$desktop" "$image" timeout "${TIMEOUT:-1500}" bash -c "
        Xvfb :99 -screen 0 $((w * 2))x${h}x24 -nolisten tcp >/dev/null 2>&1 &
        export DISPLAY=:99
        for i in \$(seq 50); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done
        node e2e/collab/two-instances.mjs"
