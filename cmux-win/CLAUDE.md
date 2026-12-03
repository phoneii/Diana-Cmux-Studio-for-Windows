# cmux-win agent notes (this directory only)

This directory is the **Windows app** (Electron + TypeScript) of the cmux-win
fork. The repo root's CLAUDE.md and `skills/` are **upstream macOS cmux
contributor rules — they do NOT apply here** (no Xcode, no reload.sh, no
Swift packaging, no xcstrings localization). Upstream code outside
`cmux-win/` is read-only behavioral spec; never modify it.

## Ground rules

- **PLAN.md in this directory is the source of truth** for scope, milestones,
  architecture, and non-goals. Read it before substantial work.
- Upstream cmux Swift/docs are the behavioral spec (pinned at `bd0b24b`):
  `docs/cli-contract.md`, `docs/configuration.md`, `docs/events.md`,
  `docs/notifications.md`, `docs/agent-hooks.md`, and the Swift sources for
  UI metrics/behavior.
- The two wmux reference repos (MIT) live in the session scratchpad, not in
  this repo. Every file adapted from them carries an attribution header and
  an entry in `THIRD_PARTY_NOTICES.md`.
- v1 divergences (per PLAN.md): English-only strings, no telemetry, no
  mobile/cloud/billing, Windows-right window controls.
- **Claude accounts** (owner 2026-12-03): new work and limit failover skip an account at >=90% of
  its 5H window or >=95% of its 7D window (`chooseAccount`). Limit failover
  (`main/agents/limit-failover.ts`, on by default, `app.autoFailover`) detects a limit from the
  transcript's `"apiError":"usage_limit_reached"` entry, never from screen text, and types the
  resume line only after the pane's claude.exe has exited.

## Build & test

- npm workspaces from this directory (`npm install` / `npm test` here, not
  at the repo root — the root `package.json`/`bun.lock` is upstream's).
- `npm run build:win` cross-builds the Windows portable artifact from Linux
  (see `scripts/build-win.mjs`); output lands in `cmux-win/dist/` for the
  user to run on the Windows host via `\\wsl$`.
- `scripts/fetch-node-pty-win32.mjs` assembles node-pty win32-x64 binaries
  from the npm tarball (they ship prebuilt; never node-gyp for Windows).
  Never flatten `prebuilds/win32-x64/conpty/` — conpty.dll and
  OpenConsole.exe must stay in that exact subfolder next to conpty.node.
- **Versions** (SemVer, one source: `apps/desktop/package.json`): test build = `npm run version:beta`
  (0.2.0 -> 0.3.0-beta.1 -> beta.2), release = `npm run version:release`; never hand-pick build folders or
  `-vN` names. Builds land in `dist/<version>/` as `Diana-Cmux-Studio-<version>-win-x64.zip`. A release
  gets a `CHANGELOG.md` entry, tag `cmux-win-v<version>` and a GitHub release on remote `github`.
- Unit tests: vitest per package, must pass on Linux. PTY integration tests
  skip gracefully where native modules are unavailable.

## Pitfalls (Windows terminal — hard-won, do not regress)

- **DA1 (`ESC[c`) must be answered in the PTY-owning process** and never
  reach the shell or be double-answered by xterm.js (doubled prompts,
  3–5s stalls, escape leakage). See `packages/pty`.
- **ConPTY silently drops oversized writes** — all PTY input goes through
  the 1KB chunked serial write path in `packages/pty`; never write to the
  PTY directly.
- **Kill the process tree (`taskkill /T /F`) before disposing the PTY**,
  or agent grandchildren (e.g. Claude's `-s` backend) are orphaned.
- **Keystroke path stays off React/state stores**: xterm onData → IPC →
  SessionHost.write, nothing else. Batch PTY→renderer output.
- Suppress no-op resizes; spawn is idempotent per surfaceId (React
  StrictMode double-mount).
- `useConptyDll:true` with catch-and-fallback to inbox ConPTY.

## Protocol compatibility

- The control socket implements cmux's newline-delimited JSON contract —
  when adding commands, match upstream namespaces/shapes
  (`Packages/macOS/CmuxControlSocket/`, `docs/cli-contract.md`), honor
  `CMUX_*` env vars, and alias `CWINMUX_*`.

## Internal codename

This fork was developed under the codename **cwinmux**. Wire- and
state-level identifiers — env vars (`CWINMUX_*`), the
named pipe (`\\.\pipe\cwinmux`), relay/socket paths
(`%LOCALAPPDATA%\cwinmux\relay`), install dirs (`~/.cwinmux/bin`), hook
bridge filenames (`cwinmux-bridge.*`), and hook/config markers keep the
`cwinmux` name on purpose, for stability across upgrades; the `cwinmux` CLI
command is a permanent alias for `cmux-win`. When writing new user-facing
strings, docs, or branding, use **cmux-win**; when writing or touching
wire/state identifiers, keep the existing `cwinmux` forms — do not invent a
`cmux-win`-prefixed variant of an identifier that already ships as
`cwinmux`-prefixed.
