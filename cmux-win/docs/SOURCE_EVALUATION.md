# DIANA Phase 0 — Source evaluation

Audit date: 2026-11-24. Scores are 1 (poor/unproven) to 5 (strong and evidenced). README claims were checked against cloned source, build files, tests, releases and workflows where available.

## Decision summary

Use [`hiesem/cmux-win`](https://github.com/hiesem/cmux-win/tree/cmux-win-main/cmux-win) as the conditional DIANA base. It reuses substantially more of the requested surface—ConPTY terminals, workspaces/splits, WSL relay, notifications, control socket/CLI, agent hooks including Hermes, session restore, process metadata and a portable Windows build—so DIANA can be an integration layer instead of a new terminal product.

[`sweetcornna/cmux-for-windows`](https://github.com/sweetcornna/cmux-for-windows) is the stronger native/low-overhead alternative, but this machine lacks all of its required build toolchain and the fork exposes less of DIANA's requested orchestration surface. Keep it as the fallback if the Electron baseline fails measured latency/RAM gates.

## Scored comparison

| Criterion | cmux-for-windows | cmux-win | Evidence / interpretation |
| --- | ---: | ---: | --- |
| Builds on Windows in principle | 4 | 4 | Both publish Windows artifacts; only cmux-win was source-built locally. |
| Builds on this machine now | 1 | 4 | WinUI fork needs Rust 1.91+, Zig, MinGW, Clang and .NET 8 SDK; cmux-win needs installed Node. |
| Terminal stability evidence | 4 | 3 | Native fork has focused Windows CI and Ghostty VT tests; cmux-win has broad tests but Windows portability defects. |
| Claude Code compatibility | 4 | 4 | Both have Claude hook/session support. |
| Codex compatibility | 4 | 4 | Both have Codex hook/session support. |
| Hermes compatibility | 2 | 4 | cmux-win ships Hermes in its hook catalog; native fork needs a new adapter. |
| Native PowerShell | 5 | 4 | Both use real ConPTY; cmux-win shell resolution tests passed. |
| WSL2 | 2 | 5 | cmux-win has distro, relay and CLI install packages; WSL is not installed locally for E2E. |
| Multiple workspaces | 5 | 5 | Implemented in both. |
| Split panes | 5 | 5 | Implemented in both. |
| Rendering performance potential | 5 | 3 | WinUI/Win2D/Ghostty is leaner; Electron/xterm needs measured proof. |
| Unicode/Thai potential | 4 | 4 | Both use mature terminal renderers; Thai manual acceptance is still pending. |
| ANSI/TUI behavior | 5 | 4 | Ghostty VT vs xterm.js; both are real terminal stacks. |
| Mouse/keyboard/copy/paste | 4 | 4 | Implemented; manual Windows acceptance still pending. |
| Resize/ConPTY | 5 | 4 | Implemented; cmux-win has unit coverage and hard-won ConPTY guards. |
| CLI/socket automation | 5 | 5 | Both expose local control surfaces; cmux-win uses `\\.\pipe\cwinmux` on Windows. |
| Agent hooks/status | 4 | 5 | cmux-win has a catalog and hook bridge for more agents, including Hermes. |
| Session restore | 3 | 4 | Native fork restores topology/cwd and provider sessions, not output/processes; cmux-win persists more layout/scrollback metadata. |
| UI customization | 3 | 5 | React/Electron surface is faster to extend for DIANA panels than WinUI/PInvoke. |
| Account manager extension | 3 | 4 | Neither implements DIANA account isolation; cmux-win already has TypeScript service boundaries. |
| Agent registry extension | 3 | 4 | cmux-win already detects agents and tracks activity; parent/child/task registry is missing. |
| Security maturity | 3 | 3 | Both use local IPC; native fork notes incomplete owner-only semantics, cmux-win still needs named-pipe ACL/auth review. |
| Maintenance/activity | 2 | 2 | Both are small community forks with old/latest single release lines, not official Manaflow Windows products. |
| Upstream mergeability | 2 | 2 | Both diverge materially; cmux-win keeps upstream as behavioral spec, not a clean merge target. |
| Installer/portable build | 4 | 4 | Native fork has unsigned Inno installer; cmux-win has unsigned zip and NSIS pipeline. |
| License clarity | 2 | 3 | Both inherit GPL-3.0-or-later scope; native fork also documents inherited MIT manifest ambiguity. Legal review is required before distribution. |

## Local build and test evidence

Candidate commit: `hiesem/cmux-win@78dcc706fb3cba99c778fffb6aeb8345edb98b0e` (`cmux-win-main`).

1. `npm ci --ignore-scripts` completed with 433 packages. npm reported 24 dependency advisories: 10 moderate, 12 high and 2 critical. No automatic fix was applied.
2. A clean first `npm run build` failed because npm enumerated `@cmux-win/cli` before its internal `control-protocol` and `wsl` packages had generated `dist/*.d.ts`.
3. Building the CLI dependencies and rerunning the root build succeeded. Renderer, main and preload bundles were produced. This is a reproducible build-order defect, not a TypeScript source failure.
4. Unit tests exposed Windows portability defects:
   - CLI: 33 failed / 23 passed because tests bind `C:\...\Temp\*.sock`; Node on Windows requires a named pipe such as `\\.\pipe\name`. A direct probe reproduced `TEMP_SOCKET EACCES` and `NAMED_PIPE OK`.
   - Keybindings: 1 failed / 61 passed because the checked-out Markdown has CRLF while the generator returns LF.
   - Metadata: 8 failed / 57 passed because tests force Linux `/proc` and `/tmp` behavior on a Windows host without platform guards.
   - Other observed packages passed, including 106 agent tests, 127 OSC/event tests, 78 PTY tests (3 skipped), 56 WSL tests, 51 session-store tests, 31 notification tests and 26 shell-integration tests.
5. The cloned branch contains upstream macOS CI but no workflow that runs the `cmux-win/` application suite on Windows. Release test counts therefore remain publisher claims until DIANA adds its own Windows gate.

The source build is sufficient to select a base, but not to claim Phase 1 acceptance. A packaged GUI/ConPTY smoke run is still required.

## Native alternative build evidence

Candidate commit: `sweetcornna/cmux-for-windows@c7e5960cfe23534833bc69b5fe0ea129b8c2768e` (release preparation for 0.3.8).

The repository has a real `windows-latest` workflow that builds Rust `x86_64-pc-windows-gnu`, runs focused VT/workspace/session tests, runs shortcut tests and builds the WinUI GUI. Local `cargo build` failed because cargo is absent; local `dotnet build` failed because only .NET runtimes, not an SDK, are installed. This is an environment block, not a source failure.

## Primary sources

- [cmux upstream](https://github.com/manaflow-ai/cmux), [CLI contract](https://github.com/manaflow-ai/cmux/blob/main/docs/cli-contract.md)
- [cmux-for-windows architecture](https://github.com/sweetcornna/cmux-for-windows/blob/main/docs/ARCHITECTURE.md), [development guide](https://github.com/sweetcornna/cmux-for-windows/blob/main/docs/DEVELOPMENT.md), [release history](https://github.com/sweetcornna/cmux-for-windows/releases), [provenance](https://github.com/sweetcornna/cmux-for-windows/blob/main/UPSTREAM.md)
- [cmux-win Windows source](https://github.com/hiesem/cmux-win/tree/cmux-win-main/cmux-win), [release](https://github.com/hiesem/cmux-win/releases)
- [Hermes Agent](https://github.com/NousResearch/hermes-agent), [profiles](https://hermes-agent.nousresearch.com/docs/user-guide/profiles), [observer hooks](https://hermes-agent.nousresearch.com/docs/developer-guide/observer-hooks)

