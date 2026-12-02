# AI kit for cmux Studio

The way we run several AI agents side by side in cmux Studio: the workflow they follow,
how they split work across panes, and the skills they use. Nothing here is tied to one
company or machine; change the names and use it.

| File | What it is |
|---|---|
| [WORKFLOW.md](WORKFLOW.md) | How the AIs work: request = approval, the short stop-and-ask list, cards, "done means", when stuck |
| [AI_IN_CMUX.md](AI_IN_CMUX.md) | Working inside cmux Studio panes: delegate to another Claude, layout, naming, one setup for all accounts |
| [sync-accounts.mjs](sync-accounts.mjs) | Keeps several Claude Code logins on one PC identical (settings, permissions, skills, MCP, plugins, memory) |

## Set up (Windows)

1. Install cmux Studio from the [releases](https://github.com/phoneii/Diana-Cmux-Studio-for-Windows/releases).
2. Copy `AI_IN_CMUX.md` to `%APPDATA%\DIANA\` and add the import shown at its top to
   `~/.claude/CLAUDE.md`. Put `WORKFLOW.md` (edited for you) in your `AGENTS.md` or `CLAUDE.md`.
3. Several Claude logins (optional): log each one in with
   `$env:CLAUDE_CONFIG_DIR = "$HOME\.claude-accounts\<name>"; claude`, copy
   `sync-accounts.mjs` to `~/.claude/team/`, and add a SessionStart hook to `~/.claude/settings.json`:
   ```json
   "hooks": { "SessionStart": [ { "hooks": [ { "type": "command",
     "command": "node \"C:/Users/<you>/.claude/team/sync-accounts.mjs\"", "timeout": 60 } ] } ] }
   ```
   The first run copies the master's setup to every account; check `~/.claude/team/sync.log`.
   It backs up nothing, so copy your `~/.claude*` folders before the first run.

## Skills we use

Install them from their authors (we do not copy third-party skills here):

| Skill | Use | Install |
|---|---|---|
| `ponytail` | simplest code that works, no bloat | Claude plugin `ponytail` |
| `code-review`, `deep-research` | review before deploy; research when stuck | built-in Claude Code skills/plugins |
| `debug-mantra`, `scrutinize`, `post-mortem` | debugging discipline, outsider review, incident write-up | `npx skills add thananon/9arm-skills` |
| `pptx` and other document skills | Office files | `npx skills add anthropics/skills` |
| `find-skills` | search for more skills | `npx skills find <keyword>` |
