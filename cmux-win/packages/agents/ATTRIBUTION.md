# Attribution — @cmux-win/agents

Portions of this package are adapted from **wmux**
(https://github.com/openwong2kim/wmux), an independent MIT-licensed Windows
reimplementation of cmux used as a learning corpus for cmux-win (see the
repo-level `THIRD_PARTY_NOTICES.md` and `PLAN.md`).

The agent catalog, hook-event definitions, session-index formats, and
notification/resume semantics are modeled on **cmux** (GPL-3.0,
manaflow-ai/cmux, pinned at upstream commit `bd0b24b`) — specifically
`CLI/CMUXCLI+AgentHook{Definitions,Catalog,Payload}.swift`,
`CLI/CMUXCLI+ClaudePushNotificationHook.swift`,
`CLI/CMUXCLI+CodexFireAndForgetHooks.swift`,
`Sources/SessionIndexStore.swift`,
`Sources/SessionIndexStore+CodexSQL.swift`, `docs/agent-hooks.md`, and
`docs/cli-contract.md`. cmux-win is a GPL-3.0 fork of cmux; that upstream is
the behavioral spec, not third-party code, so it carries no separate license
notice here.

## Original license (wmux)

MIT License

Copyright (c) 2025 openwong2kim

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Ported files

| cmux-win file (this package) | wmux original | Notes |
| --- | --- | --- |
| `src/detector.ts` | `src/main/pty/AgentDetector.ts` | Faithful port of gated output-pattern detection (per-agent gates, box-drawing-anchored approval prompts, critical-action patterns with risk levels, per-turn emission dedup + `resetEmissionState`). cmux-win adds Codex/Pi TUI patterns and keeps the identical ANSI-strip + CR/LF line-splitting. |
| `src/activity.ts` | `src/main/pty/ActivityMonitor.ts` | Faithful port of throughput busy/idle detection (>2000B/3s active, 5s idle, once-per-cycle `onActive`, reschedule throttle). cmux-win swaps the ambient `Date.now`/`setTimeout` for an injectable `Clock` so tests need no fake-timer globals and the app can supply its own scheduler. |
| `src/hooks/apply.ts` | `src/cli/commands/setupHooks.ts` | Ported mechanics: atomic tmp+rename writes, prototype-pollution-safe JSON reviver, marker-based idempotent install/remove, corruption-aware load (never clobber a user config). Generalized from Claude-only to the catalog's JSON/TOML/extension-file targets. |
| `src/hooks/bridge.ts` | `integrations/claude/hooks/hooks.json` + `setupHooks.ts` bridge-copy | The generated bridge `.mjs` posts hook payloads to the cmux-win control socket; the stable-install-path convention (`userData/hooks/…`) mirrors wmux's `~/.wmux/hooks/` rationale (survive app updates). |
| `test/detector.test.ts` | `src/main/pty/__tests__/AgentDetector.test.ts` | Ported suite + new Codex/Pi fixtures. |
| `test/activity.test.ts` | `src/main/pty/__tests__/ActivityMonitor.test.ts` | Ported suite, retargeted onto the injectable clock. |

Each ported source/test file carries an attribution header referencing this
file. This package as a whole is distributed under the repository's
GPL-3.0-or-later license; the MIT notice above applies to the adapted
portions as required by the MIT license.
