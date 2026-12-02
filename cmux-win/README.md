# cmux-win — cmux for Windows

cmux-win is a Windows port of [cmux](https://github.com/manaflow-ai/cmux), the
Ghostty-based terminal for AI coding agents (Claude Code, Codex, and more)
that otherwise has no official Windows build. cmux-win brings that same
terminal experience to Windows 10/11 and WSL2. This directory contains the
Windows app; everything else in the repo is upstream cmux (macOS), kept as
the behavioral spec (pinned at `bd0b24b`). GPL-3.0-or-later, like upstream.

**Same features, same look, same protocols, on Windows:** vertical workspace
sidebar with git/PR/port/notification metadata, split panes + canvas mode,
notification rings/panel/toasts, multi-agent integration (Claude Code,
Codex, Pi, Gemini, Cursor, Copilot, Kimi, OpenCode, Amp, Rovo, Hermes),
command palette, in-app browser + markdown/diff panels, session restore,
cmux-compatible control socket + `cmux-win` CLI (the original `cwinmux`
command still works too, as a permanent alias), settings with live-reload
`~/.config/cmux/cmux.json` — and **WSL2 first-class**: per-distro shells,
an in-WSL CLI, and a loopback relay so agents inside WSL reach the app with
zero setup. Non-goals: mobile companion, cloud VMs, billing, telemetry.

## Install (Windows 10/11 x64)

Download `Diana-Cmux-Studio-Setup-<version>-x64.exe` (installer) or
`Diana-Cmux-Studio-<version>-win-x64.zip` (extract and run) from the
[releases](https://github.com/phoneii/Diana-Cmux-Studio-for-Windows/releases/latest).
AI workflow, pane rules and skills: [ai-kit/](ai-kit/README.md).
Unsigned dev builds trigger SmartScreen: More info → Run anyway.

## Quick start

- `Ctrl+N` new workspace · `Alt+Shift+=` / `Alt+Shift+-` split · `Ctrl+Shift+P` palette · `Ctrl+,` settings · `Ctrl+Alt+B` file explorer/dock
- Inside any pane: `cmux-win ping`, `cmux-win notify --title Hi --body There`, `cmux-win top`, `cmux-win diff`, `cmux-win markdown README.md`
- Agents: `cmux-win hooks setup --agent claude` (or `--agent all`), then run your agent — rings/badges/toasts fire when it needs you. In WSL: `cmux-win wsl install-cli --distro Ubuntu` first.
- Full keybinding table: `packages/keybindings/KEYBINDINGS.md`. Config: `%USERPROFILE%\.config\cmux\cmux.json` (cmux-compatible JSONC).

## Development

Linux (or WSL) dev loop — the app runs headlessly under xvfb with real PTYs:

```bash
cd cmux-win
npm install --ignore-scripts   # node-pty ships prebuilds; no compiler needed
npm run build
npm test                        # all package unit suites
npm run e2e                     # 12 Playwright suites against the real app
npm run build:win               # cross-builds the Windows zip from Linux
```

`scripts/setup-linux-gui.sh` bootstraps a user-space xvfb sysroot when the
host lacks GUI libraries (no root needed). See `PLAN.md` for architecture
and milestones, `WINDOWS-CHECKLIST.md` for the Windows-only acceptance
items, `THIRD_PARTY_NOTICES.md` + per-package `ATTRIBUTION.md` for code
adapted from the MIT-licensed wmux projects (amirlehmam, openwong2kim).

### Internal codename

This project was developed under the codename **cwinmux**. Wire- and
state-level identifiers deliberately keep that name for stability across
upgrades — environment variables (`CWINMUX_*`), the named pipe
(`\\.\pipe\cwinmux`), the WSL relay directory (`%LOCALAPPDATA%\cwinmux\relay`),
the in-WSL install path (`~/.cwinmux/bin`), hook-bridge filenames
(`cwinmux-bridge.*`), and other on-disk/wire markers all continue to use
`cwinmux`, and the `cwinmux` CLI command is a permanent alias for
`cmux-win`. New code should use **cmux-win** for anything user-facing or
branding-related, and the existing `cwinmux` identifiers for wire/state.
