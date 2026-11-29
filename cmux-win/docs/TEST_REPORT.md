# DIANA Phase 0 / Phase 1 terminal test report

> Newer product UI and native-agent acceptance: see `UI_VERIFICATION_20261125.md`. The results below preserve the November 24 baseline; the current DIANA artifact is under `dist/diana/`.

Date: 2026-11-24 (Asia/Bangkok)

Baseline: cmux-win 0.1.0 at upstream commit `78dcc706fb3cba99c778fffb6aeb8345edb98b0e`, with the DIANA baseline fixes in this worktree.

## Automated gates

| Gate | Result | Evidence |
| --- | --- | --- |
| Clean dependency install | Pass | `npm ci --ignore-scripts`: 433 packages installed. |
| Clean root build | Pass | Internal control-protocol and WSL declarations are built before workspace fan-out; desktop typecheck, renderer and Electron bundles all completed. |
| Full unit suite on Windows | Pass | 809 passed, 10 skipped. Skips are the existing Linux `/proc` and POSIX PTY integration cases. |
| Production dependency audit | Pass | `npm audit --omit=dev --json`: 0 vulnerabilities across the production graph. |
| Development dependency audit | Open debt | 24 advisories: 10 moderate, 12 high, 2 critical. They are confined to build/test tooling; upgrades require major-version validation and were not force-applied. |
| Portable Windows package | Pass | `dist/cmux-win-0.1.0-win.zip`, 152,723,221 bytes, SHA-256 `B1A80A36AA077040894F033B718A39B6721E957BA0ACA6EF4F4AA8CDBB174A68`. |
| Native PTY payload | Pass | Packager verified all node-pty 1.1.0 win32-x64 PE/N-API files, including ConPTY and WinPTY fallbacks. |
| Packaged Windows Phase 1 E2E | Pass | `npm run e2e:windows-phase1`: 10/10 checks for split, independent PTYs, input, divider resize, restore and shutdown cleanup. |

## Packaged runtime checks

- The unpacked packaged executable started and bound `\\.\pipe\cwinmux`.
- The bundled CLI completed `ping` with `PONG` and empty stderr.
- The renderer exposed a real PowerShell terminal surface with its own `powershell.exe` and `OpenConsole.exe` processes.
- Thai text `ทดสอบภาษาไทย` rendered correctly, and PowerShell ANSI color rendered `GREEN_OK` in green.
- Claude Code opened its native safety/trust TUI in a visible workspace.
- Codex opened its native directory-trust TUI in a visible workspace.
- Hermes `chat` opened its native DIANA dashboard/TUI in a visible workspace.
- Claude, Codex and Hermes were started concurrently in separate surfaces. Process inspection saw the native chains `powershell.exe -> claude.exe`, `powershell.exe -> node.exe -> codex.exe`, and `powershell.exe -> hermes.exe -> python.exe`.
- The packaged executable created two independently usable PowerShell panes, resized them by divider drag, restored their split tree and both scrollback buffers after relaunch, and spawned new PTY PIDs.
- Graceful close ended both original PTY PIDs and both restored PTY PIDs within the 15-second acceptance window.
- No trust prompt was accepted and no model prompt was sent, so these checks did not intentionally consume model credits.

Screenshots and transient isolated user-data directories are under `.ai-work/DIANA-phase0/runtime-smoke/`; they are evidence, not release assets.

## Defects found and fixed

1. Clean builds used workspace enumeration order and compiled the CLI before internal declaration files existed. The root `prebuild` now builds the two required internal packages first.
2. Windows tests attempted to bind Unix-style `%TEMP%/*.sock` paths. They now use named pipes on Windows; real `/proc` cases are Linux-only and path/newline comparisons are platform-safe.
3. The CLI probed a Windows named pipe with `fs.statSync` while looking for a WSL relay file, which could block indefinitely. Named pipes now bypass relay-file probing, with a regression test.
4. The PTY host answered DA1 locally, but xterm also emitted a delayed duplicate reply. The renderer now suppresses xterm's duplicate, removing `[?1;2c` from the PowerShell command line.
5. PTYs inherited `TERM=dumb` from the parent automation session. Every real terminal now advertises `TERM=xterm-256color` and `COLORTERM=truecolor`; Codex TUI then started normally.

## Still unverified locally

- System clipboard copy/paste and mouse text selection were not automated because the acceptance runner must not overwrite the user's live clipboard. These still need a manual packaged-app pass.
- WSL2 behavior was not run because WSL is not installed on this host.
- Descendant cleanup beyond each tracked PTY root PID was not asserted inside the reusable E2E runner; separate runtime inspection found no DIANA benchmark root left behind.
- Installer signing identity, NSIS installer and Windows CI are not established. The verified artifact is the portable ZIP.

