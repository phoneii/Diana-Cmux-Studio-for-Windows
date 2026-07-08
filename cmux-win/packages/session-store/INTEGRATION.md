# @cmux-win/session-store — integration contract (M3 workstream C)

This package is standalone and app-agnostic. This document is the wiring
contract for the M3 session-restore feature; the wiring pass owns
`apps/desktop/**` and must not require changes to this package's public API.

`apps/desktop` depends on `@cmux-win/session-store`, never the reverse. The
package imports nothing from the app — the snapshot schema mirrors the store
structurally (see `src/session-schema.ts`).

## Public API (what the wiring pass consumes)

```ts
import {
  SessionStore,
  type SessionSnapshot,
  type LoadedSession,
  validateSession,
} from "@cmux-win/session-store";

const store = new SessionStore(sessionDir, {
  debounceMs: 1000,   // trailing debounce (default)
  maxDelayMs: 5000,   // hard cap: a pending save always lands within this
  durable: true,      // fsync tmp before rename (power-loss safe)
  // migrate: (payload, fromVersion) => migratedSnapshot | null,
});

store.beginSession();                       // write crash-marker lock
const loaded: LoadedSession | null = store.loadLatest();
store.saveSnapshot(snapshot);               // debounced; call often, it coalesces
await store.flush();                        // async: flush pending now
store.flushSync();                          // sync: for process-exit handlers
store.markCleanShutdown();                  // flushSync + remove the lock
```

`SessionStore` is a thin facade over the ported `StateWriter` (atomic
tmp+fsync+rename, debounced, corruption-tolerant, versioned envelope) and
per-surface scrollback sidecars. `RingBuffer` is also exported for the future
continuous-capture path (PLAN.md M10 daemon); v1 does not need it.

### On-disk layout under `sessionDir`

```
session.json                  versioned {version,savedAt,payload} envelope (small — no scrollback)
session.lock                  present between beginSession() and markCleanShutdown()
scrollback/surface-<n>.txt    one xterm serialize() dump per surface (surface:<n> -> surface-<n>.txt)
```

Recommended `sessionDir` (mirror cmux's XDG-state convention, Windows-adapted):
`%LOCALAPPDATA%\cwinmux\state\session` on Windows, `~/.local/state/cwinmux/session`
on the Linux dev loop. Keep it distinct from the config dir (`cmux.json` lives in
`%USERPROFILE%\.config\cmux\`).

## Building a `SessionSnapshot` from the renderer store

The snapshot round-trips `useWorkspaceStore` exactly. In the **main process**
the store state must be mirrored (the renderer owns the store); the simplest
wiring is: the renderer serializes the store slice + captures scrollback and
sends it over IPC; the main process holds the latest snapshot and drives
`SessionStore`. Field mapping (renderer store → snapshot):

| store field | snapshot field | notes |
| --- | --- | --- |
| `workspaces[]` (id, customTitle, tree, focusedSurfaceId) | `workspaces[]` | tree is already plain JSON (`store/tree.ts`), copy verbatim |
| `activeWorkspaceId` | `activeWorkspaceId` | |
| `surfaces[id]` (id, shell, cwd, title) | `surfaces[id]` | plus `distro` (from spawn spec) and `scrollback` (captured, below) |
| `sidebarCollapsed`, `sidebarWidth` | same | width already persisted to localStorage; snapshot is authoritative for restore |
| `wsSeq`, `surfaceSeq`, `nodeSeq` | same | **must** round-trip so new ids never collide with restored ones |
| — | `appVersion` | `app.getVersion()` |
| — | `platform` | `process.platform` |

`validateSession(unknown)` is exported for defensive checks; `SessionStore`
already runs it inside `loadLatest()` and quarantines anything that fails.

## Where the app hooks SAVE

Route every save through `store.saveSnapshot(snapshot)` — it is debounced and
coalesces bursts, so calling it liberally is correct and cheap. Trigger points:

1. **Store subscription (layout changes).** Subscribe to `useWorkspaceStore`
   (splits, focus, reorder, rename, sidebar resize, workspace add/close) and
   call `saveSnapshot` on change. This mirrors cmux's autosave; the debounce
   (1s trailing, 5s cap) plays the role of cmux's 8s `autosaveInterval`.
2. **Surface exit / spawn.** When a PTY spawns (cwd/pid/shell resolved) or a
   surface closes, snapshot again so cwd and the live surface set stay current.
3. **Scrollback capture.** Do NOT capture scrollback on every layout save (it
   is expensive and large). Capture it:
   - on a slower cadence (e.g. an idle/interval tick), and
   - unconditionally in the before-quit path.
   Capture via the terminal-instance cache: `getPane(surfaceId)?.serialize()`
   (`apps/desktop/src/renderer/pane-registry.ts` → `TerminalInstance.serialize()`,
   backed by `@xterm/addon-serialize`). Put the string on
   `snapshot.surfaces[id].scrollback`. The store hashes it and only rewrites the
   sidecar when it actually changed, so re-capturing unchanged buffers is nearly
   free. **Apply cmux's cap before storing:** tail-truncate to ~400,000 chars
   (cmux `maxScrollbackCharactersPerTerminal`; also 4000 lines) so files stay
   bounded — the store does not cap serialize() strings itself.
   - If a surface's `scrollback` is left `undefined` in a snapshot, the store
     keeps the previously-written sidecar and its hash (layout-only saves do not
     lose scrollback).
4. **Before-quit flush.** On Electron `before-quit`, capture scrollback for all
   live surfaces, `saveSnapshot(...)`, then `store.markCleanShutdown()` (which
   runs `flushSync()` and removes the lock). For a hard `process.on("exit")`
   last-resort, call `store.flushSync()` — it writes the pending snapshot and
   changed scrollbacks synchronously (no event loop needed).

Lifecycle ordering: call `store.beginSession()` once at startup **after**
`loadLatest()` (loadLatest reports the previous run's crash marker; beginSession
writes this run's). `SessionStore` captures lock presence at construction, so the
order of `loadLatest`/`beginSession` is actually robust either way, but this
ordering reads clearly.

## Restore flow on LAUNCH

```ts
const loaded = store.loadLatest();   // null on first launch / unrecoverable
store.beginSession();
if (loaded && sessionRestoreEnabled) {
  rebuildStoreState(loaded.snapshot);            // 1
  for (const surface of liveSurfaces(loaded.snapshot)) {
    const inst = createTerminalInstance(surface.id);
    if (surface.scrollback) inst.write(surface.scrollback);   // 2 BEFORE PTY attach
    inst.write(RESTORE_DIVIDER);                              // 3
    spawnPty(surface);                                        // 4 respawn at saved cwd/shell/distro
    attachPtyOutput(inst, surface.id);                        // 5 live output after the divider
  }
  if (loaded.unclean) noteUncleanRestore();                   // 6
}
```

1. **Rebuild store state.** Hydrate `useWorkspaceStore` from the snapshot:
   workspaces + trees + focus + surfaces + sidebar + the `*Seq` counters (so the
   next `newWorkspace`/split allocates non-colliding ids). Provide a store
   `hydrate(snapshot)` action rather than mutating fields ad hoc (respects the
   single-mutation-path rule in `workspaceStore.ts`).
2. **Write scrollback into the fresh xterm BEFORE attaching PTY output.** Use
   the serialized string captured at save time. Writing it first means restored
   history sits above any new prompt the respawned shell prints.
3. **Divider.** cmux itself replays saved scrollback and then relaunches the
   shell/agent (no hard-coded separator line in the Swift source; the restored
   command is re-run via `SessionRestoredTerminalCommandStore`). For cmux-win,
   emit a dim full-width divider (e.g. a line of `─` sized to cols, or
   `\r\n\x1b[2m── session restored ──\x1b[0m\r\n`) between restored history and
   live output so the boundary is obvious. This is a cmux-win UX convention, not
   a cmux wire requirement.
4. **Respawn PTYs** through the existing `SessionHost.spawn(spec)` using the
   saved `{shell, distro?, cwd}`. For `wsl`, `cwd` is a POSIX path; the host
   already translates. A fresh PTY at the saved cwd is the v1 model (no live
   process survival — that is M10's `DaemonSessionHost`). The shell starts
   clean; scrollback is visual history only.
5. Attach live PTY output to the instance only after steps 2–3 so nothing
   interleaves with the restored buffer.
6. See unclean handling below.

Idempotency: spawn is already idempotent per surfaceId (React StrictMode
double-mount — see `packages/pty` notes); restore must not double-spawn.

## Unclean-shutdown handling

`loaded.unclean === true` means the previous run left `session.lock` behind
(crash / SIGKILL / power loss) — it did not call `markCleanShutdown()`.

Policy (matches cmux "restore anyway"): **restore normally**; do not discard the
session. Optionally surface a subtle, non-blocking note (status line / toast:
"Recovered your last session") and/or a slightly more prominent restore divider.
Because writes are atomic (tmp+fsync+rename) and scrollback sidecars are separate
files, an unclean shutdown still leaves a fully consistent `session.json` plus
whatever scrollback had been flushed — a partial write can never corrupt the
last good snapshot. A corrupt `session.json` (rare: mid-rename power loss on a
filesystem without atomic rename) is auto-quarantined to
`session.json.corrupt-<ts>` and `loadLatest()` returns `null` (fresh start).

## Settings gate

Upstream `docs/configuration.md` has no dedicated session-restore key (cmux
restores by default; the CLI exposes `restore-session`). Proposed cmux-win keys
in `cmux.json` (add to `docs/configuration.md` + settings UI in M7; honor
`CMUX_*`/`CWINMUX_*` conventions):

| key | default | meaning |
| --- | --- | --- |
| `session.restoreOnLaunch` | `true` | rebuild the previous session on launch; when false, `loadLatest()` result is ignored (but still `beginSession()`) |
| `session.captureScrollback` | `true` | capture + persist per-surface scrollback; when false, restore rebuilds layout/cwd only |
| `session.maxScrollbackChars` | `400000` | tail-truncation cap applied by the app before `saveSnapshot` (cmux parity) |

Gate only the app-side capture/restore behavior with these; the store itself is
unconditional and has no policy.

## Notes / gotchas for the wiring pass

- **Scrollback writes are synchronous inside the debounced flush.** The store
  writes changed sidecars (and prunes) in a hook that runs immediately before
  each `session.json` write, on both the async and the sync-exit path. This
  keeps json+scrollback consistent, but a very large changed scrollback set is a
  synchronous write on the main process. It is off the keystroke path, but keep
  scrollback capture on a modest cadence, not per-keystroke.
- **Surface-id → filename.** `surface:1` maps to `scrollback/surface-1.txt`
  (`:` is illegal on NTFS). `scrollbackFileBase()` is exported if you need it.
- **Prune is automatic.** Sidecars for surfaces absent from the latest snapshot
  are deleted on the next flush — closing a surface then saving cleans it up.
- **THIRD_PARTY_NOTICES.md** at the repo root should gain a `@cmux-win/session-store`
  row (StateWriter/RingBuffer ported from openwong2kim wmux, MIT). It is outside
  this package so this workstream did not edit it; `ATTRIBUTION.md` in this
  package carries the full notice.
- **Env var identity vars** (CMUX_* / CWINMUX_*) are re-applied by the PTY host
  on respawn (cli-contract §"re-applied to every shell recreated on session
  restore"); the snapshot does not need to carry them.
