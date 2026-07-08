# Windows acceptance checklist

Optional final-acceptance checks for behaviors that only exist on Windows.
Claude's Linux e2e loop (xvfb + Playwright, `npm run e2e`) gates milestones;
these items verify the Windows-only seams whenever convenient. Run the
current build from `cmux-win/dist/` (via `\\wsl$\...\workspace\cwinmux\cwinmux\dist\`).
Unsigned build → SmartScreen: More info → Run anyway.

## M0 — hello-terminal (build: cmux-win-0.1.0-win.zip)

- [ ] App opens a dark window with a terminal running pwsh (or PowerShell 5.1/cmd fallback); titlebar strip shows shell + pid
- [ ] Typing echoes cleanly — no doubled prompt, no `?62;4;9;22c` text on the line, no multi-second first-prompt stall
- [ ] Window resize reflows the terminal without artifacts
- [ ] Large paste (multi-KB) arrives intact (ConPTY chunked-write path)
- [ ] Run a TUI (e.g. `python` REPL or `more` on a long file): no garbled repaints (bundled conpty.dll path)
- [ ] Close the window: no orphaned `pwsh.exe`/`conhost.exe`/`OpenConsole.exe` in Task Manager (taskkill tree-reap)
- [ ] **Rename note:** fresh builds use `%APPDATA%\cmux-win` (new identity `com.cmuxwin.app`); if you ever ran an older dev build, the old `%APPDATA%\cwinmux` folder is abandoned and can be deleted.

## M1 — shells, OSC, themes, find bar

- [ ] Shell picker sanity: default shell is pwsh 7 if installed (even the MS-Store install), not Windows PowerShell 5.1; `cmd` and Git Bash spawn when present
- [ ] PowerShell prompt shows shell integration working: after a failing command (`cmd /c exit 3`), no visible artifacts from the OSC 133 marks (marks are invisible; just confirm the prompt renders normally)
- [ ] `printf` equivalent from pwsh: `[char]27 + "]9;hello`a"` → check main log gets the notification (or wait for M3's UI); no escape text visible in terminal
- [ ] Title updates: `title MyWindow` in cmd (or OSC 0 from bash in WSL later) updates the titlebar strip
- [ ] Theme: out-of-box look matches cmux dark (bg #1e1e1e); if you have a ghostty config in %USERPROFILE%\.config\ghostty, it's honored
- [ ] Ctrl+F opens the find bar; Ctrl+F never reaches the shell; Escape closes; matches highlight
- [ ] Large TUI apps still repaint cleanly with shell integration active

## M2 — chrome, sidebar, splits, palette, CLI + control socket

- [ ] Window: frameless with Windows overlay controls top-right; Mica/solid dark background; titlebar shows sidebar-toggle/bell/+ cluster and workspace title
- [ ] Sidebar: Ctrl+B collapses; drag its edge to resize; workspace rows show title + shell·cwd line; drag rows to reorder
- [ ] Workspaces: Ctrl+N creates, Ctrl+1..9 switches, Ctrl+Shift+W closes focused pane (last pane closes workspace)
- [ ] Splits: Alt+Shift+= splits right, Alt+Shift+- splits down; Ctrl+Alt+Arrows move focus; dividers drag; splitting preserves the pane's scrollback and PID (no "[process exited]" ghost line)
- [ ] Terminal safety: Ctrl+D sends EOF (e.g. ends `cat`), Ctrl+C interrupts, Ctrl+R history-search — none trigger app actions
- [ ] Palette: Ctrl+Shift+P opens; typing filters; Enter runs; kbd hints shown
- [ ] CLI: inside a pane, `cmux-win ping` → PONG; `cmux-win list-workspaces` shows real workspaces; `cmux-win send --surface surface:2 "echo hi`n"` (pwsh backtick-n) writes into another pane
- [ ] Named pipe: from any Windows shell outside the app, `cmux-win ping` also works (the `cwinmux` command remains as a permanent alias) (shims dir on PATH inside app terminals only — run via the full path under %APPDATA%\cmux-win\cli-bin otherwise)

## M3 — notifications, sidebar metadata, session restore

- [ ] From a background workspace pane: `cmux-win notify --title Hi --body There` → blue ring on that pane, sidebar unread badge + latest text, bell badge; Windows toast appears only when the cmux-win window is NOT focused; clicking the toast focuses the right pane
- [ ] Notification panel (bell click): rows render, clicking one navigates + marks read
- [ ] Sidebar third line: in a git repo dir, branch + dirty dot appear; with `gh` installed and a PR branch, the PR chip; start a local server → port pill (Windows port scan uses netstat — report if pills never appear)
- [ ] Session restore: build 2 workspaces with splits, run some commands, quit, relaunch → layout + scrollback restored above a "session restored" divider, shells respawn at the saved directory
- [ ] Kill the app from Task Manager (unclean), relaunch → still restores

## M4 — WSL2 first-class

- [ ] Real `wsl.exe -l -v` enumeration parses correctly (distro names, states, versions, `*` default) — please also check if your Windows display language is non-English
- [ ] "+"/palette shell picker lists native shells + each real WSL distro; picking one spawns a real `wsl.exe -d <distro>` shell
- [ ] WSL workspace opens at the intended POSIX cwd (`--cd`); session restore reopens same distro + cwd
- [ ] Inside a WSL pane: `echo $CMUX_SOCKET_PATH` shows a `/mnt/c/...relay.json` path; `cmux-win ping` works after `cmux-win wsl install-cli --distro <X>` (real run: installs to ~/.cwinmux/bin, PATH updated, `cmux-win --version` works in a fresh shell)
- [ ] `cmux-win notify --title T --body B` from inside WSL → Windows toast attributed to that pane; click focuses it
- [ ] Security: relay binds 127.0.0.1 only; wrong password rejected; relay.pw not readable by other users

## M5 — agent integration (Claude Code, Codex, Pi)

- [ ] In WSL (where your agents live): `cmux-win hooks setup --agent claude` edits the WSL-side ~/.claude/settings.json; run a real Claude Code session → on Stop, a "finished" notification + ring; on a permission prompt, sidebar shows "Claude Code needs input" + ring; toast when window unfocused
- [ ] `cmux-win hooks status` reports installed; `uninstall` removes cleanly (your other hook entries untouched)
- [ ] Palette → "Resume agent session…" lists your recent real Claude sessions for the workspace directory; Enter resumes it in a new workspace
- [ ] KNOWN GAP (native-Windows agents only): the hook bridge invokes `node` — if you run agents in native Windows shells without Node installed, hooks won't fire (WSL unaffected). Fix queued (Electron-as-node). Report if this hits you.
- [ ] No doubled notifications: an agent with hooks installed shouldn't also produce raw OSC duplicates

## M6 — in-app browser + web panels

- [ ] Palette → "New Browser Pane": browser opens in a split; address bar navigates; back/forward/reload work; title/favicon update
- [ ] `cmux-win browser open https://example.com` from a pane opens/aims a browser pane; `cmux-win browser get-url` returns it
- [ ] `cmux-win markdown README.md` renders the file; editing the file live-reloads
- [ ] `cmux-win diff` in a dirty git repo shows the diff pane
- [ ] Session restore brings browser panes back at their URL
- [ ] (Optional) set CWINMUX_CDP_PROXY=1 → Claude's chrome-devtools-mcp can list/drive the browser pane at 127.0.0.1:9222

## M7 — settings, config, events, tray/hotkey/menus

- [ ] Config lives at `%USERPROFILE%\.config\cmux\cmux.json`; hand-edit it (add a `//` comment + a `"paneBorderColor": "#6B7280"`), save → the app live-reloads (pane dividers recolor) within ~150ms, and your comment survives a later in-app edit
- [ ] Settings window: Ctrl+, opens it as a SEPARATE window (also via palette "Settings…" and `cmux-win settings open`); left nav has General/Terminal/Notifications/Keyboard Shortcuts/WSL/About; dark themed
- [ ] Theme picker (General): swatches show light/dark preview; picking one recolors the terminal live and writes `app.theme` to cmux.json; "Use default" clears it
- [ ] Keyboard Shortcuts: click a chord, press a new combo → it rebinds live and the entry appears in cmux.json in cmux syntax; a conflicting binding shows the red conflict badge; Reset restores the default
- [ ] Custom shortcut round-trip: set `shortcuts.bindings.newTab` to `ctrl+alt+t` (file or Settings) → Ctrl+N no longer makes a workspace, Ctrl+Alt+T does
- [ ] `cmux-win config get paneBorderColor` / `cmux-win config set app.theme <name>` / `cmux-win config reload` work over the named pipe
- [ ] `cmux-win events` streams NDJSON; make a workspace/split/notification and watch the matching event frames; Ctrl+C exits; `--category`, `--limit`, `--no-heartbeat` filter as documented
- [ ] Tray: a cmux-win tray icon appears; its menu Show/Hide, New Workspace, Quit all work; enable **Settings → General → Keep running in the tray**, close the window → app stays resident in the tray, tray "Show" restores it
- [ ] Global hotkey: Ctrl+Alt+. toggles the window show/hide even when another app is focused (rebindable via `showHideAllWindows`)
- [ ] Native menu: Edit (copy/paste/select-all) and View (zoom/reload/fullscreen) roles work with their Windows accelerators
- [ ] Notifications → "Suppress only the focused surface": toggle it and confirm a banner for a non-focused pane in the visible workspace stays vs. auto-clears accordingly

## M8 — full catalog, teams, multi-window, packaging

- [ ] `cmux-win hooks setup --agent all --dry-run` lists plans for your installed agents (claude/codex/pi/gemini/cursor/copilot/kimi/opencode/amp/rovo/hermes); real setup + one real session per agent you use → status/notifications work
- [ ] Native-Windows agents (no Node installed): hooks fire via the bundled Electron bridge (cwinmux-bridge.cmd) — the M5 known gap is fixed; verify with an agent in a pwsh pane
- [ ] `cmux-win claude-teams` in a workspace: teammates appear as splits with their own agent status
- [ ] Ctrl+Shift+N opens a second window with its own workspaces; `cmux-win list-workspaces` follows the focused window; notifications land in the owning window; quit + relaunch restores both windows
- [ ] Packaging: NSIS installer .exe cannot be cross-built from Linux (wine) — install stays zip/portable for now; a one-shot GitHub Actions windows runner can produce Setup.exe when wanted

Findings → report in chat; fixes land without blocking later milestones.

## M9 — panel parity (file explorer, task manager, dock, canvas, feed, saved layouts)

- [ ] Right-sidebar Dock: Ctrl+Alt+B toggles the right sidebar for the active workspace; Ctrl+1/3/4/5 switch to Files/Tasks/Feed/Alerts; drag its left edge to resize (width persists); visibility is per-workspace
- [ ] `dock.json` (next to cmux.json, or `%USERPROFILE%\.config\cmux\dock.json`): `{ "panels": ["tasks","files","feed"], "defaultPanel": "tasks" }` reorders the tabs + picks the default; unknown ids are dropped
- [ ] File explorer (Files tab): roots at the workspace cwd and follows `cd`; dirs lazily expand; the search box filters by name; double-click a `.md` opens a markdown pane; double-click another file inserts its shell-escaped path (spaces backslash-escaped) into the focused terminal; arrows/Enter navigate; editing a file in an expanded dir refreshes it (fs.watch)
- [ ] Task manager (Tasks tab): lists workspaces → surfaces → the process tree under each shell with CPU%/mem, refreshing ~2s; on Windows the process data comes from `Get-CimInstance Win32_Process` (falls back to `tasklist`) — verify CPU% is non-zero for a busy pane and pids/ppids nest correctly; the ✕ on a surface tree-kills it (taskkill /T /F), the ✕ on a child pid kills just that process
- [ ] `cmux-win top` prints the workspace→surface→totals summary; `cmux-win top --json` prints the full snapshot with per-surface `rootPid`/`processCount`
- [ ] Canvas layout: Ctrl+Alt+C toggles the active workspace to floating panes (seeded from the tiled rects); drag a pane's title strip to move, the bottom-right corner to resize, click to raise; toggle back restores the exact split tree; relaunch restores canvas mode + positions
- [ ] Feed (Feed tab): agent hook events, approvals (Respond button), and notifications stream newest-first across surfaces; clicking a row jumps to its workspace/surface; Respond focuses the pane (the approval itself happens in the agent's own TUI)
- [ ] Saved layouts: palette "Save Layout as Template…" (Ctrl+Alt+S) prompts for a name and captures the workspace's split tree + surface kinds/cwds to `%APPDATA%\cmux-win\layouts\<name>.json`; palette "New Workspace from Layout: <name>" (and `cmux-win layout save/list/open`) opens a NEW workspace with that shape, spawning shells at the saved cwds
- [ ] Windows process-parser accuracy: the CIM/tasklist parsers are fixture-tested on Linux (`@cmux-win/proctop`), but confirm on a real Windows host that WorkingSetSize→mem and KernelModeTime+UserModeTime→CPU% read sensibly and the tree matches Task Manager

Findings → report in chat; fixes land without blocking later milestones.
