/**
 * SessionManager — the main-process owner of session persistence + restore
 * (@cwinmux/session-store). See packages/session-store/INTEGRATION.md for the
 * wiring contract.
 *
 * Ownership split (INTEGRATION.md "Building a SessionSnapshot"): the renderer
 * owns the layout store, so it serializes the store slice + captures scrollback
 * and pushes a full `SessionSnapshot` over IPC (`session:save`); this manager
 * holds the latest and drives the crash-safe `SessionStore` (atomic, debounced,
 * scrollback sidecars). Save cadence, the 400K scrollback tail cap, and the
 * before-quit flush all live on the renderer/main lifecycle wired here.
 *
 * Restore (INTEGRATION.md "Restore flow on LAUNCH"): at construction we
 * `loadLatest()` then `beginSession()`, exposing the loaded snapshot to the
 * renderer over `session:get-restore`. The renderer rebuilds its store, writes
 * scrollback into each fresh xterm before PTY attach, and respawns PTYs at the
 * saved shell/cwd. We overlay the *metadata* cwd (post-cd, more current than the
 * spawn cwd) onto each workspace's focused surface before persisting so a
 * restore lands in the directory the user was actually working in.
 */
import { app, ipcMain } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@cwinmux/session-store";
import { Channels, type RestorePayload, type SessionSnapshot } from "../../shared/ipc";
import { readSessionConfig } from "../config";
import type { MetadataService } from "../metadata/metadata-service";

/** Expand a home-collapsed cwd label (`~/x`) back to an absolute path. */
function expandHome(p: string | null): string | null {
  if (p === null) return null;
  if (p === "~") return homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homedir(), p.slice(2));
  return p;
}

export class SessionManager {
  private readonly store: SessionStore;
  private readonly restorePayload: RestorePayload | null;
  private cleanShutdownDone = false;

  constructor(
    private readonly metadata: MetadataService,
    sessionDir: string = join(app.getPath("userData"), "state", "session"),
  ) {
    this.store = new SessionStore(sessionDir);

    const restoreEnabled = readSessionConfig().restoreOnLaunch;
    const loaded = this.store.loadLatest();
    // Write THIS run's crash marker after reading the previous run's.
    this.store.beginSession();

    if (loaded && restoreEnabled) {
      this.restorePayload = { snapshot: loaded.snapshot, unclean: loaded.unclean };
      console.log(
        `[cwinmux] session: restoring ${loaded.snapshot.workspaces.length} workspace(s)` +
          `${loaded.unclean ? " (recovered from unclean shutdown)" : ""}`,
      );
    } else {
      this.restorePayload = null;
      console.log(
        `[cwinmux] session: fresh start (${loaded ? "restore disabled" : "no snapshot"})`,
      );
    }

    ipcMain.handle(Channels.sessionGetRestore, () => this.restorePayload);
    ipcMain.on(Channels.sessionSave, (_e, snapshot: SessionSnapshot) => {
      this.onSave(snapshot);
    });
  }

  /** Overlay real cwds + debounced persist. Cheap; safe to call liberally. */
  private onSave(snapshot: SessionSnapshot): void {
    // Expand collapsed cwd labels and overlay the metadata cwd (post-cd) on
    // each workspace's focused surface, so a restored shell respawns where the
    // user was actually working rather than at the original spawn dir.
    for (const surface of Object.values(snapshot.surfaces)) {
      surface.cwd = expandHome(surface.cwd);
    }
    for (const ws of snapshot.workspaces) {
      const real = this.metadata.cwdForWorkspace(ws.id);
      const focused = snapshot.surfaces[ws.focusedSurfaceId];
      if (real && focused) focused.cwd = real;
    }
    // Stamp the authoritative app/OS metadata (the renderer only has placeholders).
    snapshot.appVersion = app.getVersion();
    snapshot.platform = process.platform;
    const hasScrollback = Object.values(snapshot.surfaces).some(
      (s) => typeof s.scrollback === "string" && s.scrollback.length > 0,
    );
    this.store.saveSnapshot(snapshot);
    // A scrollback-bearing save (interval / flush / quit cadence) is flushed
    // synchronously: the store stages scrollback per-save and each subsequent
    // saveSnapshot REPLACES the pending stage, so a debounced layout-only save
    // arriving before the trailing write would otherwise clear the not-yet-
    // written scrollback. Flushing now writes the sidecars immediately; later
    // layout saves then keep them (scrollback undefined → existing sidecar
    // preserved). This is off the keystroke path (scrollback capture is a
    // modest cadence), so a synchronous write here is acceptable.
    if (hasScrollback) this.store.flushSync();
  }

  /** Clean shutdown on before-quit: flush pending state + drop the crash lock. */
  markCleanShutdown(): void {
    if (this.cleanShutdownDone) return;
    this.cleanShutdownDone = true;
    try {
      this.store.markCleanShutdown();
    } catch (err) {
      console.warn("[cwinmux] session: clean shutdown failed:", err);
    }
  }

  dispose(): void {
    this.markCleanShutdown();
    this.store.dispose();
  }
}
