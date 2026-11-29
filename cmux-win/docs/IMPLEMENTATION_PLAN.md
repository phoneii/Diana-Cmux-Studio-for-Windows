# DIANA implementation plan

Each phase must build and pass its own acceptance gate before the next begins.

## Baseline gate (finish Phase 0)

1. **Done locally:** make clean-checkout build order deterministic.
2. **Partly done:** make current unit tests platform-aware. Windows CI remains because repository-root workflows are outside the writable application subtree.
3. **Done:** review reachable npm advisories without force-upgrading; production graph is clear.
4. **Partly done:** build the portable Windows artifact and prove PowerShell/Claude/Codex/Hermes, Thai, ANSI, control IPC, split/resize, restore and PTY cleanup. System clipboard and mouse selection remain.

## Phase 1 — Terminal foundation validation

Do not create a new terminal component. Validate and harden the existing one:

- launch PowerShell, Claude Code, Codex and Hermes in separate real panes;
- verify interactive input, ANSI/TUI redraw, Thai, copy/paste, scrollback, split/resize and process cleanup;
- verify the control named pipe and hook-derived status without terminal scraping;
- measure startup, idle RAM/CPU, input latency and six-terminal behavior against Windows Terminal;
- record actual results in `TEST_REPORT.md` and `PERFORMANCE_REPORT.md`.

Acceptance: all four CLIs run natively and remain directly controllable.

## Phase 2 — Projects/workspaces

Extend the current workspace store with project metadata and switching. Prove three projects remain alive while switching. Removing a project never deletes its directory.

## Phase 3 — Accounts

Add profile metadata and process-scoped launch environments. Validate Claude A/B and Codex A/B without reading or copying tokens. Keep existing default profiles importable.

## Phase 4 — Usage

Implement only provider-supported/native status adapters, cache results and show unavailable/stale states explicitly.

## Phase 5 — Hermes bridge

Ship `diana-agent-bridge` as a Hermes plugin. Start with `spawn_agent`, `list_agents`, `get_agent_status`, `message_agent`, `interrupt_agent`, `wait_for_agent` and `collect_results`. Every spawned coding agent gets a visible native terminal.

## Phase 6 onward

Add parent/task ownership and human takeover arbitration; then profiling/live activity; then worktree scheduling; finally polish/signing/installer. Avoid speculative features until the prior acceptance gate demonstrates need.

