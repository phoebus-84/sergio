#!/usr/bin/env bash
# Entry point the controlling machine calls over SSH: ssh <host> '~/sergio/packages/render-worker/engine.sh <args>'
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
# shellcheck disable=SC1091
source .engine/env.sh
# AVG_ENGINE_TMPDIR (in .engine/env.sh): the render's temporary files there, made on each call since a
# folder in RAM (/dev/shm) is gone after a reboot. A rented engine's tuning sets it (remotion-image.ts).
if [ -n "${AVG_ENGINE_TMPDIR:-}" ] && mkdir -p "$AVG_ENGINE_TMPDIR" 2>/dev/null; then export TMPDIR="$AVG_ENGINE_TMPDIR"; fi
exec node --import tsx packages/render-worker/src/engine-cli.ts "$@"
