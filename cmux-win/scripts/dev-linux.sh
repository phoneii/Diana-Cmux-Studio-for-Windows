#!/usr/bin/env bash
# Build and launch the cwinmux desktop app on Linux for the dev loop.
#
# Builds the renderer + main + preload, then launches Electron on the built
# bundle (no Vite dev server needed for a quick run).
#
# Headless (CI / this sandbox with no X): wrap the launch with xvfb-run, e.g.
#   xvfb-run -a scripts/dev-linux.sh
# For UI-fidelity iteration, drive the launched app with Playwright and
# screenshot-compare against cmux's docs/assets (see PLAN.md Verification).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DESKTOP_DIR="$REPO_ROOT/apps/desktop"

echo "[dev-linux] building @cmux-win/desktop"
( cd "$DESKTOP_DIR" && npm run build )

# --no-sandbox: Electron's setuid sandbox usually can't initialize inside an
# unprivileged container. Safe for local dev; production builds keep the sandbox.
ELECTRON_ARGS=(".")
if [[ "${CWINMUX_NO_SANDBOX:-1}" == "1" ]]; then
  ELECTRON_ARGS+=("--no-sandbox")
fi

echo "[dev-linux] launching Electron"
cd "$DESKTOP_DIR"
exec npx --no-install electron "${ELECTRON_ARGS[@]}"
