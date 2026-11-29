/**
 * System tray (menu-bar mode) — cmux's tray affordances on Windows.
 *
 * Menu: Show/Hide cmux-win, New Workspace, Quit. `close-to-tray` (cmux.json
 * `app.closeToTray`, default OFF) keeps the app resident when the last window
 * closes instead of quitting.
 *
 * Under xvfb the tray may not render, but the Electron `Tray` API must not
 * crash — construction is guarded and the outcome (registered / unavailable)
 * is logged so the e2e can assert the API path without a visual tray.
 */
import { Menu, Tray, nativeImage, type BrowserWindow } from "electron";

export interface TrayActions {
  toggleWindow(): void;
  newWorkspace(): void;
  quit(): void;
}

// A 16x16 solid cmux-accent (#3B82F6) PNG, base64 — a valid tray image so the
// Tray never constructs from an empty image (which warns/fails on some OSes).
const ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKklEQVR42mNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFAAAB1kAAeaKk1kAAAAASUVORK5CYII=";

export class TrayManager {
  private tray: Tray | null = null;
  private registered = false;

  constructor(
    private readonly win: BrowserWindow,
    private readonly actions: TrayActions,
  ) {}

  /** Attempts to create the tray. Never throws (guarded for headless). */
  start(): void {
    try {
      const image = nativeImage.createFromDataURL(ICON_DATA_URL);
      this.tray = new Tray(image);
      this.tray.setToolTip("cmux Studio");
      this.tray.on("click", () => this.actions.toggleWindow());
      this.rebuildMenu();
      this.registered = true;
      console.log("[cmux-win] tray registered");
    } catch (error) {
      // Headless / no tray host — expected under xvfb; do not fail boot.
      console.log(`[cmux-win] tray unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** True when the tray was constructed without error (test hook). */
  isRegistered(): boolean {
    return this.registered;
  }

  private rebuildMenu(): void {
    if (!this.tray) return;
    const menu = Menu.buildFromTemplate([
      {
        label: this.win.isVisible() ? "Hide cmux Studio" : "Show cmux Studio",
        click: () => this.actions.toggleWindow(),
      },
      { label: "New Workspace", click: () => this.actions.newWorkspace() },
      { type: "separator" },
      { label: "Quit cmux Studio", click: () => this.actions.quit() },
    ]);
    this.tray.setContextMenu(menu);
  }

  /** Refresh the Show/Hide label after a visibility change. */
  refresh(): void {
    this.rebuildMenu();
  }

  dispose(): void {
    try {
      this.tray?.destroy();
    } catch {
      /* already gone */
    }
    this.tray = null;
    this.registered = false;
  }
}
