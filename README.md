<h1 align="center">cmux-win</h1>
<p align="center">cmux for Windows — a terminal with vertical tabs, split panes, and notifications for AI coding agents, first-class on Windows 10/11 and WSL2</p>

<p align="center">
  <a href="https://github.com/hiesem/cmux-win/releases/latest">⬇ Download for Windows</a> · <a href="https://github.com/manaflow-ai/cmux">macOS original: manaflow-ai/cmux</a>
</p>

> **Diana Cmux Studio for Windows** (this fork): multi-account Claude panes, delegate work to another pane, chats that come back after a restart.
> [Download the latest release](https://github.com/phoneii/Diana-Cmux-Studio-for-Windows/releases/latest) · [AI kit: workflow, pane rules and skills](cmux-win/ai-kit/README.md) · [Changelog](cmux-win/CHANGELOG.md)

<p align="center">
  <img src="./cmux-win/docs/assets/m2-02-splits.png" alt="cmux-win screenshot: workspaces and split panes" width="900" />
</p>

**cmux-win** is a Windows port of [cmux](https://github.com/manaflow-ai/cmux), the terminal built for running AI coding agents like Claude Code and Codex. cmux is macOS-only (Swift + Ghostty/Metal); cmux-win rebuilds the same experience natively for Windows — ConPTY terminals, WSL2 as a first-class citizen, and cmux's protocols kept wire-compatible — so agents, notifications, and the `cmux`-style CLI work the way the original intended, on the platform it never shipped for.

## Features

<table>
<tr>
<td width="40%" valign="middle">
<h3>Notification rings</h3>
Panes get a blue ring and workspace rows light up when a coding agent needs your attention — plus Windows toasts when the window is unfocused, wired to focus the right pane on click.
</td>
<td width="60%">
<img src="./cmux-win/docs/assets/m3a-01-ring.png" alt="Notification ring around a pane" width="100%" />
</td>
</tr>
<tr>
<td width="40%" valign="middle">
<h3>Agents are first-class</h3>
Hooks for Claude Code, Codex, Pi, Gemini, Cursor, Copilot, Kimi, OpenCode, Amp, Rovo, and Hermes: the sidebar shows who's running, who finished, and who's waiting on you. Resume past sessions from the command palette; <code>claude-teams</code> spawns teammates as native splits.
</td>
<td width="60%">
<img src="./cmux-win/docs/assets/m5-02-agent-status.png" alt="Agent needs-input status in the sidebar" width="100%" />
</td>
</tr>
<tr>
<td width="40%" valign="middle">
<h3>WSL2 first-class</h3>
Every WSL distro appears in the shell picker. Agents running inside WSL reach the app through a zero-setup loopback relay — <code>cmux-win notify</code> from a WSL pane raises a Windows toast attributed to that exact pane.
</td>
<td width="60%">
<img src="./cmux-win/docs/assets/m4-01-shell-picker.png" alt="Shell picker with WSL distros" width="100%" />
</td>
</tr>
<tr>
<td width="40%" valign="middle">
<h3>Vertical tabs, splits, and canvas</h3>
Workspace sidebar with live git branch, PR status, listening ports, and latest-notification metadata. Tile panes in a split tree, or flip a workspace into freeform canvas mode.
</td>
<td width="60%">
<img src="./cmux-win/docs/assets/m9-03-canvas.png" alt="Canvas layout mode" width="100%" />
</td>
</tr>
<tr>
<td width="40%" valign="middle">
<h3>Your Ghostty theme, your config</h3>
463 bundled Ghostty themes with cmux's stock look out of the box; reads your <code>~/.config/ghostty/config</code> and cmux-compatible <code>~/.config/cmux/cmux.json</code> (comments preserved on edits), with live reload and fully rebindable shortcuts.
</td>
<td width="60%">
<img src="./cmux-win/docs/assets/m7-01-settings.png" alt="Settings window with theme picker" width="100%" />
</td>
</tr>
</table>

Also on board: session restore that survives crashes, an in-app browser plus markdown and diff panels, a command palette, file explorer / task manager / agent-event feed in a dockable right sidebar, saved layouts, multi-window, tray + global hotkey — and a control socket that speaks cmux's JSON protocol, driven by the bundled `cmux-win` CLI from inside any pane (Windows or WSL).

```text
cmux-win ping                       # PONG, from any pane
cmux-win notify --title Done --body "Tests are green"
cmux-win hooks setup --agent all    # wire up your installed agents
cmux-win wsl install-cli --distro Ubuntu
cmux-win top | cmux-win diff | cmux-win markdown README.md
```

## Install

Windows 10/11 x64: grab the zip from [Releases](https://github.com/hiesem/cmux-win/releases), extract, run `cmux-win.exe`. Dev builds are unsigned — SmartScreen will ask once (More info → Run anyway).

## How this repo relates to cmux

This is a fork of [manaflow-ai/cmux](https://github.com/manaflow-ai/cmux). The upstream macOS app (Swift/Ghostty) is kept in-tree unmodified as the behavioral spec; the Windows app lives entirely in [`cmux-win/`](./cmux-win) (Electron + TypeScript, node-pty/ConPTY, xterm.js) and follows upstream's documented CLI/config/socket contracts so tooling written for cmux works here. Portions of the Windows terminal plumbing are adapted from the MIT-licensed wmux projects — see [`cmux-win/THIRD_PARTY_NOTICES.md`](./cmux-win/THIRD_PARTY_NOTICES.md). License: GPL-3.0-or-later, same as upstream.

## Development

```bash
cd cmux-win
npm install --ignore-scripts   # node-pty ships prebuilt binaries
npm run build && npm test      # 14 packages, ~950 unit tests
npm run e2e                    # 12 Playwright suites against the real app (xvfb)
npm run build:win              # cross-builds the Windows zip — even from Linux/WSL
```

See [`cmux-win/README.md`](./cmux-win/README.md) for the dev-loop details and [`cmux-win/PLAN.md`](./cmux-win/PLAN.md) for architecture.
