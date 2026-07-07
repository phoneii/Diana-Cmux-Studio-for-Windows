# Windows acceptance checklist

Optional final-acceptance checks for behaviors that only exist on Windows.
Claude's Linux e2e loop (xvfb + Playwright, `npm run e2e`) gates milestones;
these items verify the Windows-only seams whenever convenient. Run the
current build from `cwinmux/dist/` (via `\\wsl$\...\workspace\cwinmux\cwinmux\dist\`).
Unsigned build → SmartScreen: More info → Run anyway.

## M0 — hello-terminal (build: cwinmux-0.1.0-win.zip)

- [ ] App opens a dark window with a terminal running pwsh (or PowerShell 5.1/cmd fallback); titlebar strip shows shell + pid
- [ ] Typing echoes cleanly — no doubled prompt, no `?62;4;9;22c` text on the line, no multi-second first-prompt stall
- [ ] Window resize reflows the terminal without artifacts
- [ ] Large paste (multi-KB) arrives intact (ConPTY chunked-write path)
- [ ] Run a TUI (e.g. `python` REPL or `more` on a long file): no garbled repaints (bundled conpty.dll path)
- [ ] Close the window: no orphaned `pwsh.exe`/`conhost.exe`/`OpenConsole.exe` in Task Manager (taskkill tree-reap)

Findings → report in chat; fixes land without blocking later milestones.
