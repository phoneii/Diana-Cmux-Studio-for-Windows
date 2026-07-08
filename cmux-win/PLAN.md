# cmux-win — a Windows fork of cmux

## Context

cmux (github.com/manaflow-ai/cmux) is a Ghostty-based **native macOS** terminal for AI coding agents: vertical tab sidebar with git/PR/port/notification metadata, split panes, notification rings when agents need attention, command palette, in-app browser, SSH workspaces, agent teams. There is no Windows version. Goal: **cmux-win — cmux's behavior and design, on Windows.** The bar is "works like cmux for macOS, but for Windows": same features, same look, same protocols, same multi-agent support. Explicit non-goals: mobile/iOS companion and cloud VMs (see Non-goals).

**Why it's a rewrite, not a recompile:** cmux is ~307K LOC Swift (AppKit/SwiftUI) + ~114K LOC Swift packages embedding Ghostty (Zig, Metal) — none of it runs on Windows, and Ghostty has no official Windows support. But the porting surface is smaller than it looks: cmux's protocols are JSON and documented (`docs/cli-contract.md`, `docs/configuration.md`, `docs/events.md`, `docs/notifications.md`, `docs/agent-hooks.md`), its diff/agent-session/markdown panels are already React web bundles (`webviews/`), and two independent MIT-licensed Windows reimplementations (amirlehmam/wmux, openwong2kim/wmux — both Electron+TS+node-pty+xterm.js) are a proven-stack learning corpus with battle-tested ConPTY/OSC/agent-detection code we can legally port into a GPL fork.

## Locked decisions

- **Identity:** true GitHub fork of manaflow-ai/cmux (GPL-3.0 preserved). Behavioral spec = cmux Swift source **pinned at upstream commit `bd0b24b`** (main, 2026-07-07); parity is measured against that. The wmux ports are learning material only — targeted files ported with MIT attribution in `THIRD_PARTY_NOTICES.md`.
- **Stack:** Electron + TypeScript + React 19, node-pty 1.1.0 (ConPTY, `useConptyDll`), @xterm/xterm + WebGL addon. No native Node modules beyond node-pty. cmux's Rust `mux/` crates NOT used in v1.
- **Shells:** native Windows (pwsh/PowerShell 5.1/cmd/Git Bash) AND WSL2 distros, WSL2 first-class.
- **Multi-agent is a core goal, not an extra:** cmux's agent-hooks catalog (`docs/agent-hooks.md`, `CLI/CMUXCLI+AgentHookCatalog.swift`) is the spec — Claude Code, **Codex**, **Pi**, Gemini, Cursor, Amp, OpenCode, Copilot, Aider, Kimi, Rovo, Hermes, oh-my-* wrappers. Build one hook/detection framework (M5), then fill the catalog (M8). Detection = hooks (authoritative) + gated output patterns + throughput busy/idle, all agent-agnostic.
- **Scope:** phased to full parity. v1 core = terminal, sidebar+metadata, splits, notifications+rings, agent framework (Claude Code+Codex+Pi), command palette, in-app browser, settings, themes, session restore, cmux-compatible CLI+socket, WSL2, tray/global-hotkey/menus. Then panel parity (file explorer, task manager, dock, canvas, feed) and daemon/SSH.
- **Build loop — Claude builds AND tests autonomously, continuing until done.** Claude cross-builds Windows artifacts from this Linux sandbox (electron-builder --win; artifacts in `/workspace/cwinmux/cmux-win/dist/`, reachable from Windows via `\\wsl$`) and proceeds milestone to milestone without waiting on manual dogfood. **Primary verification is Claude's own Linux run loop:** the Electron app runs here under xvfb (user-space sysroot assembled from extracted .deb packages until the devcontainer rebuild provides system xvfb), driven by Playwright (`_electron.launch`), with screenshots read and visually judged by Claude against cmux's reference images (`docs/assets/*.png`). Real PTY on Linux via `@lydell/node-pty` prebuilt fallback (no compiler needed). Windows-ONLY behaviors (ConPTY quirks, WSL bridge, toasts, Mica, named pipes) are covered by exact ports of battle-tested wmux code + unit tests + a per-milestone `WINDOWS-CHECKLIST.md` the user runs as **optional final acceptance whenever convenient — not a gate between milestones**. Dev builds unsigned → SmartScreen warns (More info → Run anyway).
- **Process model v1:** in-process PTY behind a `SessionHost` interface; session restore via disk snapshots (serialize scrollback + layout + cwd). Detached daemon (live session survival) is post-v1 via drop-in `DaemonSessionHost` (openwong2kim documented daemon lifecycle as their hardest bug area).

## Non-goals (explicit, per user)

- **No mobile/iOS companion** (no pairing, no presence service).
- **No cloud VMs / no billing/Pro surfaces** (local-first only; `auth.*`/`vm.*`/`cloud.*` namespaces unimplemented).
- No AppleScript (Windows automation = CLI + control socket), no Rosetta/Xcode-project panel.
- **No telemetry** — cmux ships Sentry/PostHog; cmux-win ships none.
- v1 divergences (conscious): English-only strings (cmux mandates en+ja — deferred), no font ligatures (xterm addon has native baggage), Windows-right window controls.

## Repo layout (new top-level dir in the fork; upstream untouched)

```
cwinmux/                       # self-contained npm workspace (NOT bun; own package-lock)
  apps/desktop/                # Electron main + preload + renderer (React UI)
  packages/control-protocol/   # cmux JSON wire contract: named-pipe + loopback-TCP server/client
  packages/cli/                # `cmux-win` CLI — Windows shims + Linux build for inside WSL
  packages/pty/                # ConPTY SessionHost (ported amirlehmam pty-manager)
  packages/shell-integration/  # OSC 133 scripts (pwsh/PS1/bash/zsh/cmd)
  packages/agent-hooks/        # agent hook installers + bridge (catalog-driven), Windows & WSL
  packages/ghostty-theme/      # theme engine: bundled cmux-look default + Resources/ghostty/themes picker + ghostty-config parsing
  packages/session-store/      # RingBuffer + atomic StateWriter snapshot store
  scripts/                     # cross-build, prebuild fetch, self-checks, xvfb+Playwright harness
  THIRD_PARTY_NOTICES.md
```
Consumed upstream (read-only): `webviews/` (diff/agent-session panels — swap WKScriptMessageHandler bridge for Electron preload `window.cmuxAgentBridge`), `Resources/ghostty/themes` + terminfo, `Resources/markdown-viewer`, `webviews/src/appearance.ts` (port), `docs/*` contracts, `docs/assets/*.png` (visual reference).

## Architecture

- **Electron main:** window/tray/global-hotkey/menus, SessionHost (ConPTY), control server, metadata providers (git branch/PR/ports), agent detection, notification state machine + Windows toasts (AppUserModelID), snapshot writer, browser `WebContentsView` compositing, WSL bridge. Security baseline: contextIsolation, sandboxed renderers, CSP, Electron fuses (openwong2kim's hardening as reference).
- **Renderer:** React — titlebar, vertical sidebar, split tree, tabs, palette, settings, notification panel; xterm.js panes (WebGL, fit/search/web-links/unicode11/serialize/image addons). **Keystroke path bypasses React/Zustand entirely** (xterm onData → IPC → PTY).
- **Control plane:** cmux's newline-delimited JSON contract (consult `Packages/macOS/CmuxControlSocket/`), namespaces phased in (system./surface./terminal./workspace. → sidebar./notification./layout. → browser./events). Transports: named pipe `\\.\pipe\cwinmux` (primary, token-authed) + loopback TCP + `CMUX_SOCKET_PASSWORD` for WSL2 (discovery relay file under `/mnt/c`). Honor `CMUX_*` env vars for drop-in agent compat, alias `CWINMUX_*`.
- **CLI:** TS, mirrors `docs/cli-contract.md`; Windows shims via Electron `ELECTRON_RUN_AS_NODE`; stable copy at `%LOCALAPPDATA%\cwinmux\cli\`; PATH-prepend in spawned shells; Linux build auto-installed into each WSL distro (`~/.cwinmux/bin`).
- **WSL2 first-class:** distro enumeration (`wsl.exe -l -v`, UTF-16LE), `wsl.exe -d <distro> --cd <posix>`, WSLENV `/u`+`/up` propagation, two-way cwd translation, in-WSL CLI + agent hooks in WSL-side configs, `cmux-win notify` from WSL via TCP bridge.
- **Theming (Windows reality):** most Windows users have no Ghostty config — **default out-of-box theme = cmux's look** (port cmux's default light/dark), plus a theme picker over bundled `Resources/ghostty/themes` (450+), plus `~/.config/ghostty/config` parsing for dotfiles users. `packages/ghostty-theme` emits xterm ITheme + CSS vars (port `webviews/src/appearance.ts`).
- **Keyboard shortcuts:** a deliberate **Cmd→Ctrl translation table** for every cmux default (`KeyboardShortcutSettings*.swift` as source), resolving Windows collisions (Ctrl+W/Ctrl+C-in-terminal etc.); fully rebindable, persisted in cmux-compatible `cmux.json`.
- **Config in two worlds:** Windows-side `%USERPROFILE%\.config\cmux\cmux.json` is authoritative; in-WSL CLI reads it via `/mnt/c` (decision recorded in M7).
- **UI fidelity:** frameless + `titleBarOverlay`, Win11 Mica w/ solid fallback; bundle Inter (UI) + JetBrains Mono (terminal default); metrics/colors/behavior read from cmux Swift per surface — sidebar (`Sources/Sidebar/*`), rings (`Sources/Panels/WorkspaceAttentionFlashRingView.swift`, accent ~#3B82F6), splits (`DockSplitStore*.swift`, `BonsplitTabBar*.swift`), palette (`Sources/CommandPalette/*`); screenshot-compare on Linux against `docs/assets/`.

### Key ports from the wmux learning corpus (MIT → GPL with attribution; clones in scratchpad)
- amirlehmam `src/main/pty-manager.ts` — ConPTY survival kit: `useConptyDll:true` + inbox fallback; **DA1 answered in the PTY-owning process**; 1KB chunked serial writes; `taskkill /T /F` before ClosePseudoConsole; no-op-resize suppression. Plus WSLENV recipe, passive CDP proxy on :9222 (guards intact).
- openwong2kim `src/daemon/shell-integration.ts` (OSC 133, WSL-transparent), `src/main/pty/oscNotification.ts` (hardened OSC 9/777/99), `AgentDetector.ts` + `ActivityMonitor.ts` (gated patterns + throughput busy/idle — both agent-agnostic by design), `src/shared/shellResolution.ts` (MS-Store pwsh alias fix), `setupHooks.ts` (atomic settings.json editing, stable bridge path), RingBuffer/StateWriter patterns.
- Dead-ends to avoid: probe-timeout ⇒ dead (daemon split-brain), N concurrent event-poll loops, DSR-CPR paste leaks, DA1 outside the PTY process.

## Milestones (each independently dogfoodable on Windows)

| M | Deliverable | Exit criteria |
|---|---|---|
| M0 (S-M) | Pipeline + hello-terminal: **prereq checks (gh auth, node ≥20)**, scaffold, Linux cross-build, node-pty win32 prebuild acquisition, ported PTY manager, single pane, **app icon/identity + resedit (no-wine) resource stamping check**, xvfb+Playwright harness | Portable build runs on Windows: spawn pwsh, clean echo/resize, no DA1 artifacts, tree-kill on close; app screenshots on Linux |
| M1 (M) | Terminal parity: 4 native shells (Store-alias fix), xterm addons, OSC 133 + 9/777/99, theme engine (cmux default + picker + ghostty parsing) | Themed shells, find bar, OSC notifications parsed, prompt marks |
| M2 (L) | Chrome + sidebar + splits + palette + **Cmd→Ctrl shortcut table** + control socket core + CLI | Multi-workspace split UI matches cmux screenshots; `cmux-win ping/list-workspaces/new-split/send` work |
| M3 (L) | Notifications (rings/panel/toasts) + git/PR/port metadata + session restore | Rings flash, sidebar live metadata, relaunch restores layout+scrollback+cwd |
| M4 (L-XL) | **WSL2 first-class**: distros, --cd, WSLENV, TCP bridge + relay, in-WSL CLI | `cmux-win notify` from inside WSL → Windows toast; WSL workspace restores at POSIX cwd |
| M5 (L) | **Agent framework + Claude Code + Codex + Pi**: catalog-driven hooks (both worlds), detection, session index/resume (Claude JSONL + Codex SQL per `SessionIndexStore*.swift`), notification gating | Each of the 3 agents: hook → ring+toast; status in sidebar; session resume; framework adds an agent via catalog entry, not code fork |
| M6 (L) | In-app browser (`WebContentsView`, browser.* commands, CDP proxy) + reused webviews panels (diff/markdown/agent-session) | Agent drives browser pane; diff+markdown viewers render themed |
| M7 (M) | Settings UI, rebindable shortcuts, cmux.json parity + two-world config, events stream, **tray/menu-bar mode, global show/hide hotkey, app menus** | Config round-trips in cmux-compatible JSONC; `cmux-win events` streams; global hotkey toggles window |
| M8 (M-L) | **Full agent catalog** (Gemini/Cursor/Amp/OpenCode/Copilot/Aider/Kimi/Rovo/Hermes/oh-my-*), claude-teams equivalent (teammates as splits), **multi-window**, NSIS installer | Catalog agents detected+hooked; teams spawn as splits; second window works; installer ships |
| M9 (L) | **Panel parity**: file explorer, task manager (`cmux-win top`, Windows process APIs), right-sidebar Dock system, canvas layout mode, feed, saved layouts | Each panel behaviorally matches its cmux counterpart |
| M10 (post-v1) | Detached daemon (SessionHost swap, split-brain lessons), SSH workspaces/remote tmux, electron-updater, code signing, nucleo/Rust perf opts, localization | — |

## Verification

- **Linux, every milestone:** (a) vitest pure-logic suites — wire codec, CLI parser, split tree, OSC parsers, shell-integration generation, WSLENV builder, cwd translation, `wsl -l -v` fixture parsing, notification state machine, snapshot round-trip, theme parser (port wmux `.test.ts` where we port code); (b) **xvfb+Playwright e2e** — launch the real app, drive UI (splits, palette, rings, socket round-trips), **screenshot-compare against cmux's `docs/assets/` reference images** for fidelity regressions.
- **Claude's Linux e2e loop (per milestone, replaces manual dogfood as the gate):** xvfb + Playwright `_electron.launch` — spawn real shells (`@lydell/node-pty` posix backend), type/run commands, assert terminal buffer contents, exercise UI flows (splits, palette, sidebar, rings, socket round-trips), capture screenshots that Claude reads and visually judges against cmux reference images. Milestone exits when Claude's e2e run is green and the Windows artifact builds clean.
- **Windows host (user, optional final acceptance):** each milestone appends Windows-only checks to `cmux-win/WINDOWS-CHECKLIST.md` (ConPTY behavior, WSL bridge, toasts, Mica, typing latency, `cwinmux-smoke` scripts). The user runs these whenever convenient; findings feed back as fixes, but milestones do not block on them. Expect SmartScreen warning on unsigned builds.
- **Agent acceptance (M5/M8):** live sessions per agent — hook fires → ring + toast → click → focuses surface; resume works after relaunch. Claude Code in WSL is the canonical path; Codex and Pi verified the same way.

## Risks & fallbacks (top)

1. **node-pty win32 binaries from Linux** (M0 gate): official 1.1.0 prebuilds exist (`prebuild.js || node-gyp`); `@lydell/node-pty-win32-x64` on npm as fallback; one-shot GitHub Actions windows-runner as last resort. Wine/MSVC rejected.
2. **ConPTY quirks** — port the verified pty-manager fixes exactly.
3. **WSL bridge** — loopback TCP+password; fallbacks: hyper-v sockets, /mnt/c relay polling.
4. **Electron typing latency** — keystroke path off React; batch output; virtualized sidebar; throttled pollers.
5. **Exe resource stamping without wine** — verify electron-builder's pure-JS resedit path in M0; fallback: unstamped dev exe, stamp via one-shot CI.
6. **License compliance** — GPL fork; every ported MIT file listed in THIRD_PARTY_NOTICES with original copyright.
7. **CDP proxy security** — guards intact, loopback-only, opt-in flag.
8. **Agent catalog drift** — agents change their hook/config formats; catalog-driven design keeps each agent's integration a data+small-adapter change.

## Execution notes

- Orchestration: Opus/Sonnet implementation teams per workstream (pty/protocol/UI/WSL/agents), Fable orchestrates + reviews; cmux/wmux clones stay in scratchpad as reference; work happens in `/workspace` (fork clone).
- First actions on approval: prereq checks (gh auth, node) → fork manaflow-ai/cmux → clone into `/workspace` → sync this plan into the repo → scaffold `cmux-win/` → M0.
- `/workspace/cwinmux-plan.md` is the user-editable mirror of this plan; keep the two in sync when the plan changes.
