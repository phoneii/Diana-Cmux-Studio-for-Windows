# WIRING.md — integrating `@cmux-win/metadata` into the app

This package (`packages/metadata/**`) is self-contained: pure/injectable
providers plus one `MetadataHub` composing them behind a single timer wheel.
Nothing in here touches Electron, IPC, or `apps/**` — this document is the
contract the app-side integrator (a different workstream) should follow.

## 1. Package summary

| File | Exports | What it does |
| --- | --- | --- |
| `src/exec.ts` | `ExecFn`, `nodeExec`, `isExecSuccess`, `isSpawnFailure` | Injectable subprocess primitive every provider takes instead of calling `child_process` directly. |
| `src/clock.ts` | `Clock`, `systemClock`, `withJitter` | Injectable time source shared by every provider and the hub's timer wheel. |
| `src/git.ts` | `GitStatusProvider`, `GitStatusSnapshot`, `RECOMMENDED_GIT_POLL_INTERVAL_MS` | Poll-once branch/dirty/ahead-behind/worktree resolver for a cwd. |
| `src/pr.ts` | `PRStatusProvider`, `PrSnapshot`, `PrState`, `PrChecksStatus`, `RECOMMENDED_PR_POLL_INTERVAL_MS`, `RECOMMENDED_PR_POLL_JITTER_RATIO` | Poll-once `gh pr view`-backed PR/CI-check resolver for a repo root + branch. |
| `src/ports.ts` | `PortScanner`, `RECOMMENDED_PORT_SCAN_INTERVAL_MS`, `PORT_SCAN_BURST_OFFSETS_MS`, plus the individual parsers | Poll-once LISTEN-port enumerator scoped to a process subtree. Linux implementation works today; Windows implementation is parser-tested only (see §5). |
| `src/cwd.ts` | `CwdTracker`, `OscCwdParser`, `parseFileUrl`, `pollProcCwd`, `pollWindowsCwd` | OSC 7 / OSC 9;9 in-band cwd hint parsing (event-driven) + `/proc` fallback poll (Linux). |
| `src/index.ts` | `MetadataHub`, `MetadataSnapshot`, `WorkspaceMetadataInput`, `MetadataListener` | Composes the above per workspace/surface behind one timer wheel; re-exports every provider's public surface so the app only needs to import from `@cmux-win/metadata`. |

All async APIs return `null`/`[]`/`undefined` on failure rather than
throwing — a metadata provider erroring must never take down a sidebar row or
crash the main process. Nothing in this package logs; if the app wants
diagnostics, wrap the injected `exec`/`proc`/`clock` with logging shims at the
call site.

## 2. Where the hub plugs in

Construct one `MetadataHub` for the whole app (not per-window), in the
Electron **main** process (it shells out to `git`/`gh`/`netstat` and reads
`/proc`, none of which belong in a renderer):

```ts
import {
  MetadataHub,
  GitStatusProvider,
  PRStatusProvider,
  PortScanner,
  CwdTracker,
} from "@cmux-win/metadata";

const hub = new MetadataHub({
  git: new GitStatusProvider(),
  pr: new PRStatusProvider(),
  ports: new PortScanner(),   // platform defaults to process.platform
  cwdTracker: new CwdTracker(),
  // Defaults are RECOMMENDED_*_INTERVAL_MS from each provider module; override here if needed.
});
```

**Subscribe/unsubscribe lifecycle should mirror workspace-surface focus, not
window lifecycle.** Upstream cmux scopes git/PR/port polling per *panel*
(`Sources/PortScanner.swift`'s `PanelKey { workspaceId, panelId }`), i.e. per
terminal surface, using the surface's TTY/process as the scan root. Mirror
that here:

- On surface spawn (when `SessionHost` in `packages/pty` reports the spawned
  shell's pid — see that package's `SpawnSpec`/`SessionSnapshot` shape),
  call:
  ```ts
  hub.subscribe(workspaceId, { cwd: spawnCwd, rootPid: shellPid }, (snapshot) => {
    // push `snapshot` to the renderer via IPC, keyed by workspaceId
  });
  ```
  `workspaceId` should be the same id used elsewhere for sidebar rows/control
  socket references (see `docs/cli-contract.md`), not the surfaceId, if
  upstream cmux's PR badge is workspace-scoped rather than per-panel — check
  `Workspace+CustomSidebarPullRequests.swift` (workspace-level `pr`/`prs`
  fields) before deciding; git/ports can reasonably be per-surface (each
  split pane may have a different cwd) while PR is naturally per-branch
  (workspace-level, since a workspace 1:1-maps to a branch in cmux's model).
  If you go per-surface for git/ports but per-workspace for PR, run **two**
  `MetadataHub` instances (or two `subscribe()` ids) so a rename doesn't
  couple their diffing — the hub does not assume any relationship between
  subscription ids.
- On surface close/dispose: `hub.unsubscribe(workspaceId)`.
- On app quit / all-windows-closed: `hub.disposeAll()`.

## 3. Feeding cwd updates

Two paths feed `CwdTracker`, and the app should wire **both**:

1. **PTY output tap.** Wherever `packages/pty`'s `SessionHost` forwards
   PTY→renderer output chunks, also forward the same chunks (read-only tap,
   do not consume/mutate) to:
   ```ts
   hub.ingest(workspaceId, chunk);
   ```
   This is how OSC 7 / OSC 9;9 hints reach the hub. It is cheap (a regex scan
   per chunk) and safe to call on every chunk, including ones with no OSC 7 in
   them.
2. **Explicit cwd override**, e.g. when the user picks a different working
   directory for a surface, or on initial spawn before any shell output has
   arrived:
   ```ts
   hub.update(workspaceId, { cwd: newCwd });
   ```
   Also call `hub.update(workspaceId, { rootPid: newPid })` if a surface's
   shell process is ever replaced in place (e.g. "restart shell") without a
   full `unsubscribe`/`subscribe` cycle — this correctly kicks a port
   re-scan.

Either path immediately updates the emitted `cwd` field and schedules an
immediate git re-poll + a port burst-scan (see `PORT_SCAN_BURST_OFFSETS_MS`)
on the *next* tick — there is no need to call anything else after `ingest()`
or `update()`.

**`packages/shell-integration` does not emit OSC 7 today** (checked: its
`PWSH_INIT`/`BASH_INIT`/`ZSH_RC` only emit OSC 133 prompt marks — see
`packages/shell-integration/src/shell-integration.ts`). Recommend adding OSC 7
emission there, gated by the same `CWINMUX_SHELL_INTEGRATION`/
`CMUX_SHELL_INTEGRATION` opt-out already used for OSC 133, so a single env var
still disables all shell-integration output:

- **bash/zsh** (in `__cwinmux_precmd`, alongside the existing OSC 133 D/A
  emission): `printf '\033]7;file://%s%s\007' "$(hostname)" "$PWD"` (percent-
  encode `PWD` first — this package's `parseFileUrl` already
  percent-*decodes*, so any reasonable encoder on the shell side round-trips
  through it; encoding spaces as `%20` at minimum is the practical floor).
- **pwsh/PowerShell 5.1** (in the wrapped `prompt` function): `` "$esc]7;file://$env:COMPUTERNAME$($executionContext.SessionState.Path.CurrentLocation.Path -replace '\\','/')$bel" `` — note the backslash→forward-slash rewrite so `parseFileUrl`'s Windows-drive-letter rule (`/^\/[a-zA-Z]:(\/|$)/`) matches; without it a raw `C:\Users\x` path won't parse as a `file://` URL path component at all.
- **cmd.exe**: still a no-op (no prompt hook — same reason OSC 133 is a no-op
  there per that package's `CMD_INIT`).

Until that lands, Windows-native (non-WSL) surfaces have **no cwd signal at
all** — `pollWindowsCwd()` in `src/cwd.ts` is a documented always-null stub
(see its docstring for the options considered: PEB `ReadProcessMemory`,
Sysinternals-style handle enumeration, ETW — all deferred, all need native
code this package deliberately does not add). `MetadataHub`'s
`cwdFallbackIntervalMs` poll only helps **inside WSL** (Linux `/proc`); a
native Windows surface without shell-integration OSC 7 will show whatever
`cwd` was passed to `subscribe()`/`update()` at spawn time and never update
until the shell-integration change above lands. This is the single biggest
gap for Windows parity in this deliverable — flag it prominently in the M3
acceptance review.

## 4. Sidebar third-line rendering data shape

Each `MetadataSnapshot` delivered to a subscription's listener is:

```ts
interface MetadataSnapshot {
  git?: GitStatusSnapshot | null; // undefined = not polled yet; null = not a git repo
  pr?: PrSnapshot | null;         // undefined = not polled yet (or gh unavailable); null = no linked PR
  ports?: number[];               // undefined = not scanned yet; [] = scanned, nothing listening
  cwd?: string;                   // set immediately at subscribe(), updated by ingest()/update()/proc-fallback
}
```

Suggested third-line composition (mirrors upstream's branch+dirty+badge
layout, extended with the ahead/behind + checks this package adds):

- No `git` (`null`): show nothing, or the raw `cwd` basename as a fallback
  (matches upstream's "not a git repo" sidebar state).
- `git` present: `<branch>` (`detached` → render as `"@" + branch` or a
  detached-head glyph, branch here is the short SHA), a dirty dot/asterisk
  when `dirty`, and — new relative to upstream — `↑ahead ↓behind` when
  `upstream !== null` (omit entirely when `upstream === null`, don't render
  "↑0 ↓0" noise for a branch with no upstream).
- `pr` present (`!== null`): the existing PR badge (`SidebarPortDisplayText`
  sibling — there's no dedicated PR-label formatter file in the reference,
  `Workspace+CustomSidebarPullRequests.swift`'s `label` field is generated
  server/model-side upstream) plus a checks glyph: `pass` → check-mark,
  `fail` → x, `pending` → spinner/dot, `none` → omit the glyph, keep the
  badge.
- `ports` non-empty: one pill per port using the exact upstream copy from
  `Sources/SidebarPortDisplayText.swift` (`":%lld"` label,
  `"Open localhost:%lld"` tooltip — reuse those *strings*, not this
  package, for localization consistency; this package only produces the
  `number[]`).

## 5. Suggested throttles / cadences

Already wired as defaults (override via `MetadataHubOptions`):

| Provider | Constant | Default |
| --- | --- | --- |
| Git | `RECOMMENDED_GIT_POLL_INTERVAL_MS` | 2000ms |
| PR | `RECOMMENDED_PR_POLL_INTERVAL_MS` (+ `RECOMMENDED_PR_POLL_JITTER_RATIO` = 0.15) | 60000ms ± 15% |
| Ports (steady state) | `RECOMMENDED_PORT_SCAN_INTERVAL_MS` | 3000ms |
| Ports (post-kick burst) | `PORT_SCAN_BURST_OFFSETS_MS` | `[500, 1500, 3000, 5000, 7500, 10000]` ms from the kick |
| Hub tick granularity | `MetadataHubOptions.tickIntervalMs` | 500ms |
| Emit throttle (per subscription) | `MetadataHubOptions.emitThrottleMs` | 200ms |
| Cwd `/proc` fallback poll (Linux/WSL only) | `MetadataHubOptions.cwdFallbackIntervalMs` | 2000ms |

`PRStatusProvider` also enforces its own `minIntervalMs` floor (default
30000ms) **independent of the hub's cadence**, per repo root, so even a
misconfigured hub can't hammer `gh`/GitHub's rate limits.

The hub is a **single timer wheel** (`PLAN.md`'s explicit "no N poll loops"
constraint) — one recurring tick walks every subscription and only shells out
for the providers that are actually due. A `forceTick()` method exists for
tests (and is safe to call in production, e.g. a manual "refresh sidebar
now" command) but production code should just let the internal wheel run;
it self-schedules from the constructor and stops on `disposeAll()`.

## 6. Gotchas for the integrator

- **`git rev-parse --path-format=absolute` requires git ≥ 2.31** (March
  2021). `GitStatusProvider` degrades to returning `null` (looks like "not a
  repo") on an older git, not a crash — but that's a silent false negative
  worth a prereq check (`PLAN.md` already lists `gh auth`/`node ≥20` as M0
  prereqs; add a `git --version` floor there too).
- **`gh` must be installed and authenticated** for `pr.ts` to do anything;
  `PRStatusProvider.isAvailable()` feature-detects once via `gh --version`
  and permanently disables itself for that instance's lifetime if absent —
  it does not re-probe if the user installs `gh` mid-session. If the app
  wants to pick that up live, construct a fresh `PRStatusProvider` (cheap;
  it holds no other state worth preserving) after detecting a `gh` install,
  rather than trying to add a re-probe API to this package.
- **Windows port scanning is parser-tested only, not exercised end-to-end**
  from this Linux sandbox — `scanWindows()` (`src/ports.ts`) shells out to
  `netstat -ano` and `wmic process get ProcessId,ParentProcessId
  /format:csv`. `wmic` is deprecated/removed on some newer Windows builds
  (Server 2025 strips it by default); if the Windows checklist run finds it
  missing, the documented fallback (per this package's own file header) is
  `Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId` via
  `pwsh -NoProfile -Command` — same CSV-ish shape, would need a small parser
  alongside `parseWmicParentMap`, intentionally not pre-built here since it
  can't be tested against a real Windows box from this sandbox. Add a
  `WINDOWS-CHECKLIST.md` line item: "sidebar ports populate for a `npm run
  dev` child process, including after `wmic` is confirmed present/absent."
- **Windows cwd tracking has no working fallback poller** — see §3. This is
  the one piece of the M3 metadata scope that is genuinely incomplete for
  native (non-WSL) Windows until either shell-integration adds OSC 7 or a
  native cwd-query mechanism is built; don't let it block the rest of M3
  (git/PR/ports all work standalone), but do track it as a known gap.
- **`THIRD_PARTY_NOTICES.md` at the repo root is out of this package's
  write-scope** (only `packages/metadata/**` was touched for this
  deliverable). It should gain a short section pointing at this package's
  own `ATTRIBUTION.md`, mirroring the existing "wmux (amirlehmam)" / "wmux
  (openwong2kim)" sections' style — the integrator (or a follow-up pass)
  should add that when merging this package in.
- **Repo-root caching is per literal `cwd` string**, not filesystem-canonical
  — if the app ever passes a symlinked path and its resolved-real-path
  interchangeably for the "same" surface, `GitStatusProvider` will treat them
  as two independent cache entries (harmless — just a redundant `git`
  subprocess call on the first poll of the second form — but worth knowing
  if you see doubled `git rev-parse` calls in a profile).
- **`PortScanner` on darwin returns `[]`** (not implemented — out of scope;
  cmux-win is Windows+WSL, and this sandbox's dev-loop is Linux, so macOS was
  not built out here). If a macOS dev build of the Electron app is ever
  needed for local iteration, port metadata will just read empty there.
