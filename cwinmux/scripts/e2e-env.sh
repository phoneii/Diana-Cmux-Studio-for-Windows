#!/usr/bin/env bash
# e2e-env.sh — source this to get the headless GUI environment for the
# Linux self-test loop (PLAN.md "Build loop"). Runs setup-linux-gui.sh on
# first use, then sources the env.sh it generated (LD_LIBRARY_PATH into
# ~/.cwinmux-sysroot, fontconfig/XKB paths, DISPLAY, start_xvfb helper).
#
#   source scripts/e2e-env.sh && start_xvfb
#   npm run e2e            # does the above + runs the smoke test
set -u

_CWINMUX_E2E_ENV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CWINMUX_SYSROOT="${CWINMUX_SYSROOT:-$HOME/.cwinmux-sysroot}"
export CWINMUX_SYSROOT

if [ ! -f "$CWINMUX_SYSROOT/env.sh" ]; then
  echo "[e2e-env] no sysroot env found — running setup-linux-gui.sh"
  bash "$_CWINMUX_E2E_ENV_DIR/setup-linux-gui.sh" || return 1 2>/dev/null || exit 1
fi

# shellcheck disable=SC1091
source "$CWINMUX_SYSROOT/env.sh"
