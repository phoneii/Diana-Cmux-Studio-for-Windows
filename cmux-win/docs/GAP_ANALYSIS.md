# DIANA Phase 0 — Gap analysis

Baseline: cmux-win 0.1.0 source at commit `78dcc706fb3cba99c778fffb6aeb8345edb98b0e`.

## Already present — reuse, do not rebuild

- Real terminal: Electron + `node-pty` + ConPTY, xterm.js rendering, shell resolution, input chunking, process-tree cleanup and resize guards.
- Workspace UI: multiple workspaces, panes, splits, canvas layout, tabs, command palette and right-side panels.
- Local control plane: `cmux-win`/`cwinmux` CLI, newline-delimited JSON protocol, Windows named pipe and WSL loopback relay.
- Agent integration: detector/catalog, hook planning/application, status events, notifications and session index for Claude, Codex, Hermes and other CLIs.
- Persistence: workspace/session store with corruption quarantine and restore paths.
- Diagnostics inputs: git/port/process metadata, events stream, notifications and activity feed.
- Packaging: portable zip and NSIS scripts.

## Gaps by priority

| Priority | Gap | Smallest complete change |
| --- | --- | --- |
| P0 | Clean build is order-dependent | **Fixed locally:** internal declaration-producing packages build before workspace fan-out. |
| P0 | Windows test suite is not green | **Fixed locally:** 809 pass and 10 platform-specific skips. A Windows CI workflow is still missing. |
| P0 | Dependency audit reports 2 critical and 12 high advisories | **Reviewed:** production graph has 0 advisories; all 24 are development-tool paths and remain controlled debt. |
| P0 | No verified packaged Windows runtime | **Partly closed:** portable ZIP, ConPTY payload, PowerShell/Claude/Codex/Hermes, Thai, ANSI and IPC are verified. Clipboard, split/resize, restore and graceful cleanup remain. |
| P0 | Product/CLI name conflicts with existing `diana.cmd` | Brand the desktop as DIANA but reserve `diana-workspace` for its CLI until the Hermes alias is explicitly migrated. |
| P1 | No DIANA project/account registry | Add metadata over existing workspace services; keep native CLI homes and credentials outside the app database. |
| P1 | Multi-account isolation unverified | Launch child processes with per-terminal `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `HERMES_HOME`; never mutate global environment. Verify two profiles per provider with non-secret identity/status checks. |
| P1 | Agent registry lacks parent/task ownership | Extend existing agent activity records with project, task, parent agent, account and terminal surface IDs. Source status from hooks/processes only. |
| P1 | Hermes cannot yet spawn visible native agents through DIANA | Implement a Hermes plugin at the edge that calls a narrow DIANA control API; every spawn must create/focus a real terminal surface. |
| P1 | Human-input arbitration is incomplete | Add per-terminal input ownership/queue state so Hermes cannot type while a user has takeover. |
| P1 | IPC authorization needs a DIANA boundary review | Keep named pipe local, add caller/project/account checks and bounded structured arguments; never pass task text through shell interpolation. |
| P2 | Usage dashboard lacks provider-authoritative quota data | Add adapters only for documented/native status sources. Display `Unavailable` or `Stale` rather than estimates. |
| P2 | Workspace state is not a full task/event database | Add SQLite only for DIANA registry/tasks/event metadata when Phase 2 needs queries. Keep terminal scrollback and native session data in their current stores. |
| P2 | Performance targets are unmeasured | **Six-terminal baseline measured:** DIANA 995.6 MiB vs Windows Terminal 626.4 MiB. Repeat statistically at 1/6/10 terminals before an SLA. |
| P3 | Installer signing/update policy is absent | Decide signing and update channel before external distribution; keep portable build for internal pilot. |

## Explicit non-goals

- No chat UI replacing terminals.
- No new terminal emulator or agent loop.
- No token copying, automated account rotation or fabricated usage.
- No cloud service, mobile companion, billing or telemetry.
- No rewrite to WinUI unless measured Electron performance fails the agreed gate.

