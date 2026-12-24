# Changelog

All notable changes to cmux Studio (cmux-win) are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Releases are tagged `cmux-win-v<version>`; test builds
between releases are `<next minor>-beta.N`.

## [Unreleased]

## [0.3.0-beta.17] - 2026-12-24

Test build.

### Fixed

- Codex panes come back after closing and reopening cmux Studio, like Claude panes: each pane types
  `codex resume <id>` in the chat's own folder with the same `CODEX_HOME`. Before, only Claude chats were
  saved, so a Codex pane reopened as an empty shell. The pane's chat is found from Codex's own files
  (`<CODEX_HOME>/sessions/`), no hook needed: `resume <id>` on the running codex.exe, else the first new chat
  written after it started. Background `codex exec` runs and guardian reviews are never taken for a pane.
  Known limit: a chat switched inside Codex (`/new`, `/resume`) is picked up only after that Codex restarts.

## [0.3.0-beta.16] - 2026-12-19

Test build.

### Fixed

- Moving a chat to another account (limit failover or the account picker) now answers Claude Code's
  "This session belongs to another account" menu: it picks "Copy to <account> and continue", then "Continue".
  The chat goes on as a copy owned by the new account (Claude gives it a new session id). Before, the move
  stopped at that menu with "Exit" selected, which is why automatic failover seemed not to work.
- When Claude offers only "Exit" for a chat, the move stops, the chat is resumed on its own account and the
  pane says it could not move. Failover does not try that account for that chat again; it waits for the reset.
- A switch that stalls on that menu leaves a note on the pane instead of claiming a move.
- The account picker refuses while there is unsent text in the input box, so it is not lost.

## [0.3.0-beta.15] - 2026-12-19

Test build.

### Added

- Switch a pane's Claude account by hand: the account name in the pane header is now a picker. Pick another
  account and the same chat carries on there with its full history, for when automatic failover did not move it.
  Locked while Claude is working. A chat stuck on a limit is asked to continue; any other chat resumes as it was.
  Each switch is logged in `%APPDATA%\DIANA\limit-failover.log`. The same move from a pane or script:
  `cmux-win switch-account --surface surface:N --account "Claude A"`.

## [0.3.0-beta.14] - 2026-12-14

Test build.

### Added

- A Claude pane nobody has used for 30 minutes goes to sleep by itself: its claude.exe ends and gives the RAM back.
  The pane shows its section, pane name, account and the resume line; the sidebar row says it is sleeping. A click
  or Enter in the pane brings the same chat back. Each sleep is also written to `%APPDATA%\DIANA\sleeping-panes.md`.
  Never put to sleep: a pane that is working, waiting for an answer, has an unread "done", has child processes
  (background shell, MCP server, browser), scheduled a timer, is the focused pane, or has unsent typing.
  Set the minutes in Settings or `app.sleepIdleMinutes` in `cmux.json` (0 = off).
- An AI message (`send --submit`) to a sleeping pane wakes it and goes in once the chat is back.

## [0.3.0-beta.13] - 2026-12-09

Test build.

### Changed

- The fold arrow before a project name shows only while the row is pointed at or focused, like a tree view.

## [0.3.0-beta.12] - 2026-12-09

Test build.

### Added

- Each project has an arrow to fold or unfold its list of panes; the choice is kept. While a project is dragged,
  every pane list folds so only projects move.
- The line between Projects and Accounts can be dragged up and down (or moved with ↑/↓); the height is kept.
- An arrow on the sidebar edge hides the left sidebar; an arrow at the left edge brings it back (Ctrl+B still works).

### Fixed

- The Projects and Accounts scroll bars are the same thin bar on the same right edge.

## [0.3.0-beta.11] - 2026-12-09

Test build. Carries 0.3.0-beta.10.

### Added

- Start agent: the account box starts on "อัตโนมัติ" (auto). Pressing start picks the Claude account by its
  limits, the same rule as `cmux-win delegate` (room left, weekly reset first). A pane that already has an
  account keeps it.

## [0.3.0-beta.10] - 2026-12-07

Test build. Carries 0.3.0-beta.9 (never installed on its own).

### Added

- A pane waiting on an answer (a question, plan approval or permission dialog) turns the project blue.
  Read from the chat's own transcript; blue now means only "waiting".
- A pane running a shell command (PowerShell, bash, zsh) shows a yellow spinner until the prompt returns.
- Every Claude pane names the account whose limit its chat uses, also panes started by typing
  `claude`, by delegate or moved by limit failover.

### Fixed

- A pane whose subagents still run no longer shows "done"; a SubagentStop hook no longer ends the turn.

Test build.

### Added

- A project with more than 4 panes shows them 4 at a time. The toolbar has ◀ 1/2 ▶ to change
  page; panes on the other page keep running, and focusing one (from the sidebar, a
  notification or an AI) switches to its page.

## [0.3.0-beta.8] - 2026-12-06

Test build.

### Fixed
- Copy from a terminal pane: Ctrl+C copies the selected text (and does not interrupt the program); with nothing
  selected it interrupts as before. Ctrl+Shift+C always copies. Same as Windows Terminal.

## [0.3.0-beta.7] - 2026-12-06

Test build. Carries everything in 0.3.0-beta.6 (never installed on its own).

### Fixed
- Space and Shift+A-Z no longer vanish in panes where Windows delivers the key press but not the follow-up
  `keypress` event (seen with the Thai and en-US layouts installed). Those two kinds of key are now sent on
  key down, like every other printable key; IME composition, Ctrl/Alt chords and AltGr are unchanged.

## [0.3.0-beta.6] - 2026-12-06

Test build.

### Added
- `cmux-win send --submit -- "<message>"`: one command for an AI to message another pane. The app types the
  text, waits until all of it shows in the pane's input box (a long message can take Claude 10+ seconds to take
  in; an Enter before that is lost), presses Enter, then looks again at 1.5, 3, 6 and 10 seconds and presses Enter
  once more only while the text is still in the box. No separate `'\r'` and no stuck messages. Multi-line text
  goes in as one paste. The command returns at once (`OK` = going in now).
- An AI message never lands on top of what the owner is typing. While the owner has unsent text in that pane, or
  typed there in the last 5 seconds, the message waits (the CLI prints `QUEUED`, the pane header shows
  "✉ รอส่ง N") and goes in once the owner has sent or cleared their text. Several waiting messages go in order,
  one at a time. Plain `send` still writes raw keys straight away.
- `cmux-win reorder-workspace` (`--index`, `--before`, `--after`) and `cmux-win reorder-workspaces --order a,b,c`
  (upstream commands, socket `workspace.reorder` / `workspace.reorder_many`, `--dry-run` supported): an AI can
  sort the left sidebar, e.g. by urgency. They move projects the same way dragging in the sidebar does.

### Fixed
- Panes of a Claude account whose config folder is outside `~/.claude-accounts` (a profile in Settings >
  Accounts pointing anywhere, e.g. the home folder) now come back with their chat after a restart.

## [0.3.0-beta.5] - 2026-12-05

Test build.

### Added
- Markdown and diff panes have a close (X) button in their header, like terminal panes. It closes at once (a
  viewer runs no process, so there is no confirm) and leaves maximize first if that pane was maximized.
- `cmux-win delegate --agent codex` opens the helper pane with Codex instead of Claude (`--account auto` = the
  first Codex account in Settings > Accounts, or Codex's own login when there is none). Codex's folder prompt
  is a permission choice, so the owner answers it; Claude's trust prompt is still answered by the app.

## [0.3.0-beta.4] - 2026-12-03

Test build.

### Added
- **Work moves to an account that still has limit, by itself** (on by default; Settings > General to turn it off).
  When a pane's Claude account hits its 5-hour or weekly limit, the app copies that chat to an account with room,
  resumes it in the same pane and tells it to carry on. The pane header says where it moved and why. If every
  account is out, the header shows when it continues, and the chat continues by itself at that reset. Each move is
  logged in `%APPDATA%\DIANA\limit-failover.log`.

### Changed
- An account at 90% of its 5-hour window or 95% of its week no longer takes new work: `delegate` refuses with the
  time the first account frees up instead of starting a helper that stops at once.

### Fixed (earlier 0.3.0 betas)
- Pictures belong to the pane they went to, with a picture button in that pane's header (beta.1).
- After a restart each chat resumes in the folder that holds it, and the resume line is no longer typed into a
  running Claude (beta.2).
- Ctrl+V pastes pictures with the Thai keyboard layout on (beta.3).

## [0.2.0] - 2026-11-29

First public release.

### Added
- **Accounts**: add several Claude / Codex accounts, each with its own config folder. Every pane shows which
  account it runs on, and the limit bars (5-hour and 7-day) for each Claude account.
- **Projects sidebar**: one entry per project with a status icon (working, waiting for you, done and unread);
  drag projects to reorder them.
- **New project = one pane per account** you have, side by side.
- **Chats come back after a restart**: each pane resumes its own Claude chat in its folder, on the same account.
- **Hand work to another Claude**: `cmux-win delegate --brief <file>` splits your pane and starts a helper on the
  account whose weekly limit resets first (`cmux-win pick-account` shows the choice and why).
- **Pane names** follow what the chat is about; double-click a name to rename it, or `cmux-win rename-tab`.
- **Image tray** at the bottom right: drop pictures or press Ctrl+V, see how many there are with their paths and
  previews, and send them to a pane. Pictures can also be dropped straight onto a terminal.
- **Drag panes** by the grip in their header: the middle of a pane swaps them, a side splits it, the window edge
  makes the pane span that whole side.
- Paste a screenshot or copied files into a terminal (the path is pasted, so AI CLIs attach the image).
- New CLI verbs: `delegate`, `pick-account`, `close-surface`, `rename-tab`.
- Smooth scrolling in terminals.

### Fixed
- A pane no longer shows "done" while its AI is still working on the turn.
- Limit bars no longer disappear when the usage service asks us to slow down; the last reading stays and is
  refreshed after 5 minutes.

### Changed
- Builds land in `dist/<version>/` and are named `Diana-Cmux-Studio-<version>-win-x64.zip` /
  `Diana-Cmux-Studio-Setup-<version>-x64.exe`. The product name, app id and data folder (`%APPDATA%\DIANA`) are
  unchanged, so existing installs keep their chats and settings.

## [0.1.0]

Private start of the Windows port.

[0.2.0]: https://github.com/phoneii/Diana-Cmux-Studio-for-Windows/releases/tag/cmux-win-v0.2.0
