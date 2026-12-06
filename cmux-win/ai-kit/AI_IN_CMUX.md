# Working inside cmux Studio

Put this file at `%APPDATA%\DIANA\AI_IN_CMUX.md` and add to `~/.claude/CLAUDE.md`:

```
# cmux Studio panes (all AIs)
When `CMUX_SURFACE_ID` is set you run in a cmux Studio pane: follow
@~/AppData/Roaming/DIANA/AI_IN_CMUX.md
```

You are in a cmux Studio pane when `CMUX_SURFACE_ID` is set (e.g. `surface:32`).
Every AI splits big jobs across panes by itself, and spends the Claude account whose
weekly limit resets first. No need to ask first.

## Split work to another Claude (one command)

1. Write a brief file: goal, scope (files/apps), what "done" means (tests, before/after
   screenshots), what NOT to do (no push/deploy unless the brief says so), and the
   language to report in. Put it next to your run notes, e.g. `runs/<run>/BRIEF.md`.
2. Run: `cmux-win delegate --brief <absolute path to BRIEF.md>`
   - The app splits your pane, picks the account (`auto`: the one whose 7-day limit
     resets first and still has room), starts Claude in the brief's folder with the
     brief, and accepts the folder-trust prompt. It prints the new `surface:N` and why
     that account was picked.
   - Options: `--account "<profile name>"` to force one, `--down` to split below instead
     of right, `--cwd <dir>` for another working folder, `--task "<short text>"` instead
     of a brief for a small job.
   - `--agent codex` starts Codex instead of Claude (`auto` = the first Codex account in
     Accounts). Codex asks about the folder itself: the owner answers that prompt.
3. Follow up: `cmux-win send --surface surface:N --submit -- "<message>"` (one command:
   the app presses Enter once your text has landed, so no separate `'\r'`). If the owner is
   typing in that pane, the app holds the message (`QUEUED`, "✉ รอส่ง" on the pane header)
   and sends it when they have sent or cleared their text. Plain `send` (no `--submit`) is
   for raw keys only, e.g. `'\e[B'` or Ctrl+U. Status: `cmux-win top`.
   Sort the sidebar (e.g. most urgent first): `cmux-win reorder-workspaces --order 3,0,5`
   (indexes or `workspace:N` refs from `cmux-win list-workspaces`; the rest keep their order).
   Its screen: `%APPDATA%\DIANA\state\session\scrollback\surface-N.txt` (strip ANSI codes).
4. When the helper has reported and you merged its work: `cmux-win close-surface --surface surface:N`.

Split when the job has parts that can run in parallel for 20+ minutes (e.g. a user test
pass while you fix, or two apps). Keep at most 2 helpers. You stay the lead: you merge,
run the full tests, and deploy.

**Layout, same in every section:** the lead stays on the left. First helper: `delegate`
as is (opens on the right). Second helper: add `--down` (opens under the lead). Do not
split a helper's pane. A helper that needs help asks its lead instead of splitting again.

**One writer per worktree.** Two panes never edit the same checkout; give a helper its
own git worktree. **One deploy at a time** on a shared server: take a lock folder
(`mkdir <run>/LOCK` fails when someone holds it), release it after health checks pass.

## Name your pane

`cmux-win rename-tab "<topic>"` (your own pane by default; `--surface surface:N` for a
helper; `--clear` = automatic). A name the owner typed stays until they clear it.

## One setup for every account

Several Claude logins share one setup. The master is `~/.claude`; each other login lives
in `~/.claude-accounts/<name>` (started with `CLAUDE_CONFIG_DIR`). `sync-accounts.mjs`
copies the master to the others at every session start, so when the owner adds something,
put it in the master:

- rules for every AI: `~/.claude/CLAUDE.md` or this file
- permissions, hooks, plugins on/off: `~/.claude/settings.json`
  (an "always allow" granted in any account is shared too)
- skills, agents, commands: `~/.claude/skills|agents|commands/`
- MCP servers: add in any account (`claude mcp add -s user ...`); the next sync copies it
- auto-memory is shared per project folder

## Do not

- Do not close or restart cmux Studio yourself: it kills every AI pane. After the owner
  restarts it, each pane resumes its own chat by itself.
