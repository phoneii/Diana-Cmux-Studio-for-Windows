# How the AIs work for the owner

One workflow for every agent (Claude, Codex, Gemini, any other) in every project folder.
Copy it into your own `AGENTS.md` or `~/.claude/CLAUDE.md` and change the names.

## The owner's request is the approval

Do the work, then report in one short summary in the owner's language. Silence = OK.
Never end small or medium work with "approve?"; end with what starts next.

Stop and ask **only** for:

- a failing test that is not on the known-failures list
- touching something on a server that someone else changed
- database schema, real data, writes into another system of record
- money rules, deleting data, new cost
- a large job: one question on the whole plan, never slice by slice

## Who does what

| Who | Role |
|---|---|
| Owner | says what is wrong or wanted; tries it on the real screen |
| Lead AI (Claude) | writes the card, briefs the builder, reviews, final polish, commits, deploys |
| Builder AI (e.g. Codex run hidden) | builds from the brief; returns patch, tests and a result note; no questions, push or deploy |
| Cheap text models | drafting, summaries, OCR; they never touch files |

The brief is the only channel to a builder: it carries the card and the "Done means" list.

## The card (top of every brief)

```
Name: <short, the owner's words>
Problem: <what happens, to whom, which screen>
Done when the owner sees: <1-3 points>
Size: S / M / L
Apps and data touched: <app, tables>
Plan (M/L): <files and functions, what existing code is reused>
Old debt fixed along the way: <one small item, or "none">
```

| Size | Example | Prepare |
|---|---|---|
| S | text, a limit, one-spot bug | 2-3 line card, just do it |
| M | button, column, screen fix, endpoint on existing data | full card, before/after screenshots if it touches a screen |
| L | schema, data owner, server move | one plan with visuals, ask once, slices of ~200 lines, a second agent reviews the plan |

**Done means:** a test that fails on the old code and passes on the new (every bug);
bloat numbers (lines +/-, files); before/after screenshots for screens; no files
unrelated to the card.

**Old debt rides along:** when a card touches an old app, fix one small item from that
app's debt list. No separate cleanup campaigns.

## Rule tiers

1. **Core** (only the owner changes it): humans decide only where it is hard to undo;
   small work gets short instructions; agree with pictures and tables, not long text;
   thin slices; catch bloat with automated checks; a second identical mistake fixes the
   system and adds a check.
2. **Owner's habits** (only the owner changes it): stop bloat before adding features,
   measure before fixing, reuse before building.
3. **Tricks and settings** (agents may adjust, record date and source, report it):
   low-risk tricks that only change how the AI works. Trial a month, drop if not helpful.

## Stuck

| Job | Stuck when |
|---|---|
| S | 2 failed attempts or ~1 hour |
| M | review/test fails twice, owner says "not it" twice on one screen, or half a day |
| L | any slice hits the M rule |
| Recurring | the same issue shows up in the lessons file twice |
| Context | session above ~60% context with no progress |

Stuck: stop guessing. Read earlier research notes first; if not enough, do deep research
and write the result into the standards file with date and source (replace superseded
rules, do not append).

## Check before you act

Before touching a server (main or backup), a restart, an app's location or port, a
backup, or how to connect to anything: look it up in your own notes first, then check the
live system. Do not work from memory or an old note. Found nothing, or the note was
wrong? Add a pointer (links only, never passwords or keys) so the next AI finds it.

## Skills by task

| When | Skill |
|---|---|
| bug | `debug-mantra` |
| review before deploy | `scrutinize` / `code-review` |
| outage or incident with real data | `post-mortem` |
| writing code | `ponytail` |
| stuck | `deep-research` |

Install commands are in [README.md](README.md).
