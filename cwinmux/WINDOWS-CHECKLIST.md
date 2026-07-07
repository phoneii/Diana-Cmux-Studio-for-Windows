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

## M1 — shells, OSC, themes, find bar

- [ ] Shell picker sanity: default shell is pwsh 7 if installed (even the MS-Store install), not Windows PowerShell 5.1; `cmd` and Git Bash spawn when present
- [ ] PowerShell prompt shows shell integration working: after a failing command (`cmd /c exit 3`), no visible artifacts from the OSC 133 marks (marks are invisible; just confirm the prompt renders normally)
- [ ] `printf` equivalent from pwsh: `[char]27 + "]9;hello`a"` → check main log gets the notification (or wait for M3's UI); no escape text visible in terminal
- [ ] Title updates: `title MyWindow` in cmd (or OSC 0 from bash in WSL later) updates the titlebar strip
- [ ] Theme: out-of-box look matches cmux dark (bg #1e1e1e); if you have a ghostty config in %USERPROFILE%\.config\ghostty, it's honored
- [ ] Ctrl+F opens the find bar; Ctrl+F never reaches the shell; Escape closes; matches highlight
- [ ] Large TUI apps still repaint cleanly with shell integration active

Findings → report in chat; fixes land without blocking later milestones.
