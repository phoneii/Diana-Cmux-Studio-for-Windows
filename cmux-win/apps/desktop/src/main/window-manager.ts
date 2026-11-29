/**
 * WindowManager — M8 multi-window. cmux's model: windows are peers and each
 * workspace belongs to a window; opening a second window (Ctrl+Shift+N / palette
 * "New Window") gives it its own workspace set. In cmux-win each window is its
 * own renderer (its own zustand store), so this manager only has to:
 *
 *   - create/track BrowserWindows, each with a stable id + creation index (the
 *     index seeds the renderer's id counters via `?w=<index>` so surface ids
 *     stay globally unique across windows — one shared SessionHost keys by id),
 *   - own a RendererBridge PER window and expose the FOCUSED window's bridge
 *     (the control facade's snapshot/ops target the focused window),
 *   - broadcast main→renderer pushes to every live window (each renderer filters
 *     to its own surfaces/workspaces),
 *   - map a surface id → owning window (registered at spawn) so notifications
 *     and toast-clicks route to the right window.
 *
 * Out of scope (documented): moving a workspace between windows.
 */
import { BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const BACKGROUND = "#101216";

export interface AppWindow {
  readonly id: string;
  /** 0-based creation index; seeds the renderer id range (index * stride). */
  readonly index: number;
  readonly win: BrowserWindow;
}

export type WindowLoad = (appWindow: AppWindow) => void | Promise<void>;

export class WindowManager {
  private readonly windows: AppWindow[] = [];
  private nextIndex = 0;
  private focusedId: string | null = null;
  private readonly surfaceWindow = new Map<string, string>();
  private readonly focusListeners = new Set<() => void>();
  /** Wired by index.ts: per-window service setup + renderer load. */
  private loader: WindowLoad | null = null;

  setLoader(loader: WindowLoad): void {
    this.loader = loader;
  }

  /** Create a new peer window (fresh surface set unless the loader restores). */
  create(index?: number): AppWindow {
    const idx = index ?? this.nextIndex;
    this.nextIndex = Math.max(this.nextIndex, idx + 1);
    const isWin = process.platform === "win32";
    const win = new BrowserWindow({
      width: 1200,
      height: 840,
      minWidth: 390,
      minHeight: 320,
      show: false,
      backgroundColor: BACKGROUND,
      autoHideMenuBar: true,
      ...(isWin
        ? {
            titleBarStyle: "hidden" as const,
            titleBarOverlay: { color: BACKGROUND, symbolColor: "#d4d4d4", height: 48 },
          }
        : {}),
      webPreferences: {
        preload: join(__dirname, "../preload/index.cjs"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });

    const appWindow: AppWindow = { id: randomUUID().toUpperCase(), index: idx, win };
    this.windows.push(appWindow);
    if (this.focusedId === null) this.focusedId = appWindow.id;

    win.once("ready-to-show", () => win.show());
    win.on("focus", () => {
      this.focusedId = appWindow.id;
      this.emitFocusChange();
    });
    win.on("closed", () => {
      const i = this.windows.findIndex((w) => w.id === appWindow.id);
      if (i >= 0) this.windows.splice(i, 1);
      for (const [sid, wid] of this.surfaceWindow) if (wid === appWindow.id) this.surfaceWindow.delete(sid);
      if (this.focusedId === appWindow.id) {
        this.focusedId = this.windows[0]?.id ?? null;
      }
      this.emitFocusChange();
    });

    void this.loader?.(appWindow);
    return appWindow;
  }

  /** Window id lookups. */
  all(): readonly AppWindow[] {
    return this.windows;
  }
  count(): number {
    return this.windows.length;
  }
  byId(id: string): AppWindow | undefined {
    return this.windows.find((w) => w.id === id);
  }
  byIndex(index: number): AppWindow | undefined {
    return this.windows.find((w) => w.index === index);
  }
  bySender(wc: Electron.WebContents): AppWindow | undefined {
    return this.windows.find((w) => !w.win.isDestroyed() && w.win.webContents.id === wc.id);
  }

  /** The focused window (Electron truth first, else the tracked id, else [0]). */
  focused(): AppWindow | undefined {
    const electronFocused = BrowserWindow.getFocusedWindow();
    if (electronFocused !== null) {
      const match = this.windows.find((w) => w.win === electronFocused);
      if (match !== undefined) return match;
    }
    if (this.focusedId !== null) {
      const tracked = this.byId(this.focusedId);
      if (tracked !== undefined) return tracked;
    }
    return this.windows[0];
  }

  primary(): AppWindow | undefined {
    return this.windows[0];
  }

  /** Broadcast a renderer push to every live window. */
  broadcast(channel: string, payload: unknown): void {
    for (const { win } of this.windows) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
      win.webContents.send(channel, payload);
    }
  }

  /** Send to one window only. */
  sendTo(id: string, channel: string, payload: unknown): void {
    const w = this.byId(id);
    if (w === undefined || w.win.isDestroyed() || w.win.webContents.isDestroyed()) return;
    w.win.webContents.send(channel, payload);
  }

  // ── surface → window registry (spawn/exit) ────────────────────────────────
  bindSurface(surfaceId: string, windowId: string): void {
    this.surfaceWindow.set(surfaceId, windowId);
  }
  unbindSurface(surfaceId: string): void {
    this.surfaceWindow.delete(surfaceId);
  }
  windowForSurface(surfaceId: string): AppWindow | undefined {
    const wid = this.surfaceWindow.get(surfaceId);
    return wid !== undefined ? this.byId(wid) : undefined;
  }

  /** Whether ANY cmux-win window is focused (app-level notification gate). */
  anyFocused(): boolean {
    return this.windows.some((w) => !w.win.isDestroyed() && w.win.isFocused());
  }

  onFocusChange(cb: () => void): () => void {
    this.focusListeners.add(cb);
    return () => this.focusListeners.delete(cb);
  }
  private emitFocusChange(): void {
    for (const cb of this.focusListeners) cb();
  }
}
