/**
 * FileService (M9) — the main-process backend for the file-explorer panel.
 *
 * The renderer owns the lazy tree UI; main owns the filesystem: it reads one
 * directory's entries on demand (`fs:read-dir`) and watches the set of currently
 * EXPANDED directories (`fs:watch`), pushing `fs:changed` when any of them
 * changes so the renderer refetches just that dir. Watches are scoped to the
 * expanded set (perf: never a recursive whole-tree watch), debounced per dir,
 * and reconciled on every set update (added dirs get a watcher, removed dirs
 * lose theirs).
 */
import { ipcMain, type WebContents } from "electron";
import { readdirSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Channels, type FsChangedEvent, type FsEntry, type FsReadDirResult } from "../../shared/ipc";

const WATCH_DEBOUNCE_MS = 300; // cmux FileWatcher throttle.

/** Expand a leading ~ (the PTY reports home-collapsed cwds) to an absolute path. */
function expandTilde(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return join(homedir(), p.slice(2));
  return p;
}

export class FileService {
  /** dir → its watcher (single global set; single-window in v1). */
  private readonly watchers = new Map<string, FSWatcher>();
  private readonly debounces = new Map<string, NodeJS.Timeout>();
  /** WebContents to push change events to (last requester wins; v1 single window). */
  private target: WebContents | null = null;

  registerIpc(): void {
    ipcMain.handle(Channels.fsReadDir, (_e, path: string): FsReadDirResult => this.readDir(path));
    ipcMain.on(Channels.fsWatch, (event, dirs: string[]) => {
      this.target = event.sender;
      this.reconcile(Array.isArray(dirs) ? dirs : []);
    });
  }

  private readDir(rawPath: string): FsReadDirResult {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
      return { path: String(rawPath), entries: [], error: "empty path" };
    }
    const path = expandTilde(rawPath);
    try {
      const dirents = readdirSync(path, { withFileTypes: true });
      const entries: FsEntry[] = [];
      for (const d of dirents) {
        let isDir = d.isDirectory();
        // Resolve symlinked directories so they expand like real dirs.
        if (d.isSymbolicLink()) {
          try {
            isDir = readdirSync(join(path, d.name)) !== undefined;
          } catch {
            isDir = false;
          }
        }
        entries.push({ name: d.name, isDir });
      }
      // Directories first, then case-insensitive name (cmux sortedChildren).
      entries.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      });
      return { path, entries };
    } catch (error) {
      return { path, entries: [], error: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Add watchers for newly-expanded dirs, drop watchers for collapsed ones. */
  private reconcile(dirs: string[]): void {
    // Watch the ORIGINAL (possibly ~) paths as keys but expand for the OS watch,
    // and push the change back keyed by the original so the renderer matches.
    const want = new Set(dirs);
    for (const [dir, watcher] of this.watchers) {
      if (!want.has(dir)) {
        try {
          watcher.close();
        } catch {
          /* already closed */
        }
        this.watchers.delete(dir);
      }
    }
    for (const dir of want) {
      if (this.watchers.has(dir)) continue;
      try {
        const watcher = watch(expandTilde(dir), () => this.onDirEvent(dir));
        this.watchers.set(dir, watcher);
      } catch {
        /* dir vanished / not watchable — ignore */
      }
    }
  }

  private onDirEvent(dir: string): void {
    const existing = this.debounces.get(dir);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.debounces.delete(dir);
      const target = this.target;
      if (target && !target.isDestroyed()) {
        const payload: FsChangedEvent = { dir };
        target.send(Channels.fsChanged, payload);
      }
    }, WATCH_DEBOUNCE_MS);
    timer.unref?.();
    this.debounces.set(dir, timer);
  }

  dispose(): void {
    for (const t of this.debounces.values()) clearTimeout(t);
    this.debounces.clear();
    for (const w of this.watchers.values()) {
      try {
        w.close();
      } catch {
        /* ignore */
      }
    }
    this.watchers.clear();
    ipcMain.removeHandler(Channels.fsReadDir);
    ipcMain.removeAllListeners(Channels.fsWatch);
  }
}
