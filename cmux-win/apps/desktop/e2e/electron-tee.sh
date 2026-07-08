#!/usr/bin/env bash
# electron-tee.sh — exec Electron while teeing its stdout/stderr to
# $CWINMUX_E2E_MAIN_LOG. Used as playwright's executablePath so the smoke
# test can assert on early main-process output (e.g. the
# "[cmux-win] SessionHost: @cmux-win/pty" line) that is otherwise consumed
# by playwright before test listeners attach. Streams stay attached so
# playwright's CDP handshake on stderr still works.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ELECTRON="$HERE/../../../node_modules/electron/dist/electron"
LOG="${CWINMUX_E2E_MAIN_LOG:-$HERE/screenshots/main-process.log}"
mkdir -p "$(dirname "$LOG")"
: > "$LOG"
exec "$ELECTRON" "$@" > >(tee -a "$LOG") 2> >(tee -a "$LOG" >&2)
