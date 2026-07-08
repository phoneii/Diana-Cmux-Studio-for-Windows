/**
 * SessionManager — session persistence + restore (@cmux-win/session-store),
 * M8 window-aware.
 *
 * Each window's renderer pushes its OWN per-window `SessionSnapshot`
 * (`session:save`); this manager keys them by the window's creation index
 * (resolved from the IPC sender via the WindowManager) and persists ONE
 * aggregate snapshot with a `windows[]` wrapper:
 *
 *   - top-level `workspaces` / `activeWorkspaceId` / seqs = window 0's (so an
 *     OLD single-window reader still restores window 0),
 *   - top-level `surfaces` = the UNION of every window's surfaces (surface ids
 *     are globally unique, so scrollback sidecars stage correctly and each
 *     window's restore payload can carry the full map — extras are ignored),
 *   - `windows[]` carries each window's own workspaces/activeWorkspaceId/seqs.
 *
 * On launch we `loadLatest()`, split it back into per-index restore payloads,
 * and expose `windowCount` so the bootstrap recreates every window. A snapshot
 * with no `windows[]` (pre-M8) restores as a single window at index 0.
 */
import { app, ipcMain } from "electron";
import { homedir } from "node:os";
import { join } from "node:path";
import { SessionStore } from "@cmux-win/session-store";
import { Channels, type RestorePayload, type SessionSnapshot } from "../../shared/ipc";
import { readSessionConfig } from "../config";
import type { MetadataService } from "../metadata/metadata-service";
import type { WindowManager } from "../window-manager";

/** One window's slice inside the persisted `windows[]` wrapper. */
interface PersistedWindow {
  index: number;
  workspaces: SessionSnapshot["workspaces"];
  activeWorkspaceId: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  wsSeq: number;
  surfaceSeq: number;
  nodeSeq: number;
}

type MultiSnapshot = SessionSnapshot & { windows?: PersistedWindow[] };

function expandHome(p: string | null): string | null {
  if (p === null) return null;
  if (p === "~") return homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homedir(), p.slice(2));
  return p;
}

export class SessionManager {
  private readonly store: SessionStore;
  /** index → restore payload built from the loaded snapshot. */
  private readonly restoreByIndex = new Map<number, RestorePayload>();
  /** Number of windows to recreate on launch (≥1). */
  readonly windowCount: number;
  /** index → the latest per-window snapshot the renderer pushed. */
  private readonly latestByIndex = new Map<number, SessionSnapshot>();
  private cleanShutdownDone = false;

  constructor(
    private readonly metadata: MetadataService,
    private readonly windows: WindowManager,
    sessionDir: string = join(app.getPath("userData"), "state", "session"),
  ) {
    this.store = new SessionStore(sessionDir);

    const restoreEnabled = readSessionConfig().restoreOnLaunch;
    const loaded = this.store.loadLatest();
    this.store.beginSession();

    if (loaded && restoreEnabled) {
      const persisted = this.splitLoaded(loaded.snapshot as MultiSnapshot);
      let n = 0;
      for (const { index, snapshot } of persisted) {
        this.restoreByIndex.set(index, { snapshot, unclean: loaded.unclean });
        n = Math.max(n, index + 1);
      }
      this.windowCount = Math.max(1, n);
      console.log(
        `[cmux-win] session: restoring ${this.windowCount} window(s)` +
          `${loaded.unclean ? " (recovered from unclean shutdown)" : ""}`,
      );
    } else {
      this.windowCount = 1;
      console.log(
        `[cmux-win] session: fresh start (${loaded ? "restore disabled" : "no snapshot"})`,
      );
    }

    ipcMain.handle(Channels.sessionGetRestore, (event) => this.restoreFor(event.sender));
    ipcMain.on(Channels.sessionSave, (event, snapshot: SessionSnapshot) => {
      this.onSave(event.sender, snapshot);
    });
  }

  /** Split a loaded aggregate snapshot into per-window restore snapshots. */
  private splitLoaded(loaded: MultiSnapshot): { index: number; snapshot: SessionSnapshot }[] {
    const unionSurfaces = loaded.surfaces;
    const base = {
      surfaces: unionSurfaces,
      appVersion: loaded.appVersion,
      platform: loaded.platform,
    };
    if (Array.isArray(loaded.windows) && loaded.windows.length > 0) {
      return loaded.windows
        .filter((w) => Array.isArray(w.workspaces) && w.workspaces.length > 0)
        .map((w) => ({
          index: w.index,
          snapshot: {
            ...base,
            workspaces: w.workspaces,
            activeWorkspaceId: w.activeWorkspaceId,
            sidebarCollapsed: w.sidebarCollapsed,
            sidebarWidth: w.sidebarWidth,
            wsSeq: w.wsSeq,
            surfaceSeq: w.surfaceSeq,
            nodeSeq: w.nodeSeq,
          },
        }));
    }
    // Pre-M8 single-window snapshot: restore as window 0.
    if (loaded.workspaces.length === 0) return [];
    return [{ index: 0, snapshot: loaded }];
  }

  /** Restore payload for the window that owns this IPC sender (or null). */
  private restoreFor(sender: Electron.WebContents): RestorePayload | null {
    const index = this.windows.bySender(sender)?.index ?? 0;
    return this.restoreByIndex.get(index) ?? null;
  }

  private onSave(sender: Electron.WebContents, snapshot: SessionSnapshot): void {
    const index = this.windows.bySender(sender)?.index ?? 0;
    for (const surface of Object.values(snapshot.surfaces)) {
      surface.cwd = expandHome(surface.cwd);
    }
    for (const ws of snapshot.workspaces) {
      const real = this.metadata.cwdForWorkspace(ws.id);
      const focused = snapshot.surfaces[ws.focusedSurfaceId];
      if (real && focused) focused.cwd = real;
    }
    this.latestByIndex.set(index, snapshot);

    const merged = this.aggregate();
    merged.appVersion = app.getVersion();
    merged.platform = process.platform;
    const hasScrollback = Object.values(merged.surfaces).some(
      (s) => typeof s.scrollback === "string" && s.scrollback.length > 0,
    );
    this.store.saveSnapshot(merged);
    if (hasScrollback) this.store.flushSync();
  }

  /** Fold every window's latest snapshot into one aggregate with `windows[]`. */
  private aggregate(): MultiSnapshot {
    const indices = [...this.latestByIndex.keys()].sort((a, b) => a - b);
    const base = this.latestByIndex.get(indices[0] ?? 0)!;
    const surfaces: SessionSnapshot["surfaces"] = {};
    const windows: PersistedWindow[] = [];
    for (const i of indices) {
      const snap = this.latestByIndex.get(i)!;
      Object.assign(surfaces, snap.surfaces);
      windows.push({
        index: i,
        workspaces: snap.workspaces,
        activeWorkspaceId: snap.activeWorkspaceId,
        sidebarCollapsed: snap.sidebarCollapsed,
        sidebarWidth: snap.sidebarWidth,
        wsSeq: snap.wsSeq,
        surfaceSeq: snap.surfaceSeq,
        nodeSeq: snap.nodeSeq,
      });
    }
    return {
      // Top-level = window 0 (backward-compatible single-window read).
      workspaces: base.workspaces,
      activeWorkspaceId: base.activeWorkspaceId,
      surfaces,
      sidebarCollapsed: base.sidebarCollapsed,
      sidebarWidth: base.sidebarWidth,
      wsSeq: base.wsSeq,
      surfaceSeq: base.surfaceSeq,
      nodeSeq: base.nodeSeq,
      appVersion: base.appVersion,
      platform: base.platform,
      windows,
    };
  }

  markCleanShutdown(): void {
    if (this.cleanShutdownDone) return;
    this.cleanShutdownDone = true;
    try {
      this.store.markCleanShutdown();
    } catch (err) {
      console.warn("[cmux-win] session: clean shutdown failed:", err);
    }
  }

  dispose(): void {
    this.markCleanShutdown();
    this.store.dispose();
  }
}
