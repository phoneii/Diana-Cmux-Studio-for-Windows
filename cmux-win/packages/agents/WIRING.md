# WIRING — `@cmux-win/agents` → app integration contract (M5)

This package is **pure logic**: no Electron, no PTY ownership, no process
enumeration, no socket server. It gives the app (`apps/desktop`, owned by
another workstream) the pieces to wire agent integration together. This doc is
the seam: what the app taps, what it must implement, and how the pieces route.

Everything here is catalog-driven — adding an agent is a `catalog.ts` entry (+
at most a tiny adapter), never a code fork (PLAN.md M5/M8 bar). First-class
NOW: **Claude Code, Codex, Pi**. The rest are detection-only stubs.

---

## 1. PTY tap points (detector + activity per surface)

For each terminal **surface** the app owns one `AgentDetector` and shares one
`ActivityMonitor` (keyed by surface id). Both are fed the raw PTY output
**after** the app's existing OSC parse, on the same hot path as
`@cmux-win/osc`. Keystroke path stays off this (CLAUDE.md rule).

```ts
import { AgentDetector, ActivityMonitor } from "@cmux-win/agents";

const activity = new ActivityMonitor(); // one per app (or per surface)
const detector = new AgentDetector();   // one per surface

// on surface create:
activity.start(surfaceId);
const offEvent = detector.onEvent((e) => routeAgentStatus(surfaceId, e));
const offCrit  = detector.onCritical((c) => routeCritical(surfaceId, c));
const offIdle  = activity.onActiveToIdle((id) => setStatus(id, "idle-candidate"));
const offBusy  = activity.onActive((id) => {
  setStatus(id, "running");
  detector.resetEmissionState(); // new burst = new turn → re-arm idle prompts
});

// on PTY data (Buffer → string, same chunk you already decode):
detector.feed(text);
activity.feed(surfaceId, chunk.byteLength);

// on surface dispose: offEvent(); offCrit(); offIdle(); offBusy(); activity.stop(surfaceId);
```

- `AgentDetector` gives the **agent identity** (gate-matched banner) and
  discrete states (`running`/`waiting`/`awaiting_input`/`complete`) plus
  critical-action alerts (`rm -rf`, `git push --force`, `DROP TABLE`, …) with
  `review`/`critical` risk levels.
- `ActivityMonitor` gives **throughput busy/idle** independent of any pattern
  (the agent-agnostic fallback): `onActive` = running, `onActiveToIdle` =
  quiet for 5s after a burst. Use it to drive the `running` indicator and to
  reset the detector's per-turn dedup.
- Injectable `Clock` (`new ActivityMonitor({ clock })`) lets the app supply a
  throttled/virtualized scheduler; default uses host timers.

**Detection is a union of three signals** (cmux's model): hooks (authoritative)
> output patterns (this detector) > throughput (activity). When a hook fires
for a surface, prefer it and treat detector output as corroboration.

---

## 2. Hook bridge → notification / status routing

### Install (per world — see §7)

```ts
import {
  planInstall, applyInstall, applyRemove,
  generateBridgeScript, defaultBridgeInstallPath, installBridge,
} from "@cmux-win/agents";

const ctx = {
  platform: "win",                 // or "posix" for a WSL distro / Linux
  home,                            // %USERPROFILE% or the in-WSL $HOME
  env,                             // for CODEX_HOME / PI_CODING_AGENT_DIR / CLAUDE_CONFIG_DIR
  bridgePath: defaultBridgeInstallPath({ platform, home }, app.getPath("userData")),
};

installBridge(ctx.bridgePath, generateBridgeScript()); // copy once, refresh on update
const plan = planInstall("claude", ctx);               // pure, previewable
const outcome = applyInstall(plan);                    // atomic, idempotent
// uninstall: applyRemove(plan) — surgical, only cwinmux-owned entries
```

`planInstall` returns an `InstallPlan` (list of `FileEdit`s: path + marker +
mutation). Nothing touches disk until `applyInstall`/`applyRemove`. Re-running
install is a no-op (`unchanged`); remove leaves foreign hooks intact; a
corrupted user config aborts (`status: "error"`) rather than being clobbered.

### The bridge → control socket

The generated `cwinmux-bridge.mjs` is the hook **command** each agent runs. It
reads the hook payload on **stdin**, reads routing/socket context from the
**environment**, posts one control request, and exits 0 (a hook never blocks or
fails a turn). Deliberate divergence from cmux: the bridge is **self-guarding**
(it checks the disable env var + socket ref itself) so the same command works in
`cmd`/`pwsh`/`bash` with **no POSIX shell wrapper**.

**The app MUST implement this control method** (`@cmux-win/control-protocol`
server, `AGENT_HOOK_METHOD` = `"agent.hook"`):

```jsonc
// newline-delimited JSON request the bridge sends:
{ "id": "<uuid>", "method": "agent.hook", "params": {
    "agent": "claude",            // catalog id
    "event": "Stop",              // the agent's event name (as installed)
    "surfaceId": "surface:3" | null,   // from CMUX_SURFACE_ID
    "workspaceId": "workspace:1" | null,
    "payload": { /* the agent's raw hook JSON, verbatim */ },
    "password": "…"               // present only for TCP/WSL bridge
} }
```

The app maps `(agent, event)` → a **normalized `HookPayloadKind`** via the
catalog (`entry.hookConfig.events[].payloadKind`) and routes:

| payloadKind | app action |
| --- | --- |
| `session-start` | create/refresh the restore record (`~/.cmuxterm/<agent>-hook-sessions.json`) with session id + cwd + surface |
| `prompt-submit` | status → **running** |
| `stop` / `subagent-stop` | status → **idle**; ring + toast ("Agent finished") |
| `approval-request` | status → **awaiting-input**; ring + toast ("Needs input"); Feed approval card |
| `approval-response` | clear awaiting-input |
| `notification` | user-facing toast (Claude PushNotification bridge via `PostToolUse`; see below) |
| `pre-tool-use` / `post-tool-use` | Feed telemetry only (no ring) |
| `session-end` | for restorable agents this is a per-turn boundary — record stop, do NOT destroy the restore record |

**Claude PushNotification** rides `PostToolUse`: cmux suppresses the tool's raw
OSC notification on hook-integrated surfaces, so the bridge is the only path
that makes those pushes visible. Mirror the tool's decision — skip only when the
tool reports `disabledReason: "user_present" | "config_off"` (see
`CLI/CMUXCLI+ClaudePushNotificationHook.swift`). The app parses this from the
`payload.tool_response`.

**Raw-OSC suppression**: on any surface where a hook-integrated agent is live,
the app should drop raw OSC 9/777 desktop notifications (`@cmux-win/osc`) to
avoid double-notifying — the hook is authoritative.

---

## 3. `cmux-win hooks setup` CLI verb mapping

Mirror `docs/cli-contract.md` (upstream `cmux hooks …`); honor `CMUX_*` env,
alias `CWINMUX_*`. The CLI (`packages/cli`) calls into this package:

| CLI verb | this package |
| --- | --- |
| `cmux-win hooks setup [agent…]` / `--agent <name>` | for each hook-capable agent whose binary is on PATH: `installBridge` + `applyInstall(planInstall(id, ctx))`. Skip agents not on PATH; print a summary. |
| `cmux-win hooks uninstall [agent…]` | `applyRemove(planInstall(id, ctx))` |
| `cmux-win hooks <agent> install` / `uninstall` | single-agent forms |
| `cmux-win hooks <agent> <event>` (+ `claude-hook`, `codex` aliases) | **runtime** hook handler — normally the bridge posts directly; these verbs remain as CLI fallbacks that forward the same `agent.hook` request. `hooks feed --source <agent>` → Feed context. |
| `cmux-win claude-teams` | (later) launch Claude with team integration; teammates as splits (M8). |

Supported agent names track `docs/agent-hooks.md`; `agentById` accepts aliases
(`rovo`→`rovodev`, `hermes`→`hermes-agent`). Only `claude`/`codex`/`pi` install
real hooks in M5; the rest report "detection-only in this build".

---

## 4. Sidebar agent-status states

Drive the sidebar per surface from the merged signal (hook > detector >
activity). States mirror cmux:

- **running** — `prompt-submit` hook, or `AgentDetector` `running`, or
  `ActivityMonitor.onActive`. Accent spinner.
- **awaiting-input** — `approval-request` hook, or detector `awaiting_input`.
  This is the **ring flash** state (accent ~#3B82F6, per PLAN.md) + toast.
- **idle** — `stop` hook, or detector `waiting`/`complete`, or
  `onActiveToIdle`. Ring clears; this is the hibernation-eligible state.

`getLastAgent()` / `getActiveAgents()` on the detector give the agent label/icon
for the row.

---

## 5. Session index → resume UI

```ts
import { readAgentSessions } from "@cmux-win/agents";
const sessions = readAgentSessions("claude", { platform, home }, { cwdFilter, limit });
// SessionEntry: { id, agent, sessionId, title, preview?, cwd?, gitBranch?,
//                 modifiedMs, filePath?, resumeCommand, specifics }
```

- **Claude** → reads `~/.claude/projects/<encoded-cwd>/<id>.jsonl` (tolerant of
  schema drift; tails last message for preview). `CLAUDE_CONFIG_DIR` honored.
- **Codex** → reads the JSONL rollouts under `~/.codex/sessions/**​/*.jsonl`.
  **No SQLite dependency** — see §8. `CODEX_HOME` honored.
- **Pi** → `sessionIndex.kind: "none"`; `readAgentSessions` returns `[]`. Pi
  resume rides the **hook session store** (`~/.cmuxterm/pi-hook-sessions.json`),
  which the app writes from `session-start` hooks; the app builds the resume UI
  row from that store, not from a transcript scan.

On resume, run `entry.resumeCommand` (`claude --resume <id>`, `codex resume
<id>`, `pi --session <id>`). For WSL surfaces, translate a Windows-side
`cwdFilter` with `winToWslPath` before reading an in-WSL index, and translate a
WSL transcript's `cwd` back with `wslToWinPath(cwd, distro)` for display.

---

## 6. Process matching (dual detection, process half)

The app enumerates processes (Windows process APIs / `ps` in WSL) and passes
identities to the **pure matcher**:

```ts
import { matchProcesses } from "@cmux-win/agents";
const matches = matchProcesses(runningProcs, platform); // [{ agentId, matchedOn, matchedToken }]
```

Handles direct exe basenames (`claude`, `claude.exe`, case-insensitive on win)
and runtime/wrapper argv scanning (`node …/claude`, `npx codex`,
`wsl.exe -d Ubuntu claude`, oh-my-* re-execs). Use this to confirm a surface's
agent when no hook/banner has fired yet, and to find the PID for
hibernation/kill (the app associates PID↔surface via the hook session store).

---

## 7. Per-world installs (Windows + each WSL distro)

Hooks must be installed **once per world** because each world has its own home
and its own agent binaries:

- **Windows native**: `ctx = { platform: "win", home: %USERPROFILE%, env,
  bridgePath: <userData>\hooks\cwinmux-bridge.mjs }`. Config files land under
  `%USERPROFILE%\.claude`, `%USERPROFILE%\.codex`, etc.
- **Each WSL distro**: `ctx = { platform: "posix", home: <in-WSL $HOME>, env,
  bridgePath: ~/.cwinmux/hooks/cwinmux-bridge.mjs }`. The POSIX path form IS
  the in-WSL path. Install the bridge and edit configs **inside** the distro
  (the hook command runs inside WSL). The in-WSL bridge discovers the Windows
  control endpoint via the **relay file** it reads when no socket env is set:
  `$CWINMUX_RELAY_FILE` or `/mnt/c/ProgramData/cwinmux/relay.json` =
  `{ socket, password }`, which the app writes for the loopback-TCP bridge
  (PLAN.md M4). Honor `CMUX_SOCKET_PASSWORD` / `CWINMUX_SOCKET_PASSWORD`.

The `packages/wsl` package does not exist yet; when it lands, the relay-file
convention above is the contract. Until then the app defines the relay path and
writes it during WSL bridge setup.

---

## 8. sql.js decision (Codex)

**Not needed.** cmux's primary Codex path queries `~/.codex/state_5.sqlite`
(`threads` table) purely as a **pre-extracted speed cache**; every field it
exposes (id, cwd, git branch, model, approval policy, sandbox, effort, thread
name, first user message) is present in the JSONL rollout and parsed by
`readCodexSessions` with zero native/WASM dependencies. cmux itself falls back
to the same file scan when the DB is absent. If a future perf need arises for
very large histories, `sql.js` (WASM) can be added as an **optional** index
accelerator behind the same `SessionEntry` output — but M5 ships pure-file.
