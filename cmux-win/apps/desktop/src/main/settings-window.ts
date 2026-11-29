/**
 * Settings window — a separate BrowserWindow that shares the renderer bundle
 * via a `#settings` hash route (cmux ships Settings as its own window; the
 * renderer's `main.tsx` branches on `location.hash` to mount the Settings app
 * instead of the main workspace UI).
 *
 * Lazy-created: constructed on first `open()` and reused afterwards. It shares
 * the same preload (so `window.cwinmux` config methods work) and registers with
 * ConfigService so config reloads reach it. Section navigation is delivered
 * over the `settings:section` channel when the window already exists.
 */
import { BrowserWindow } from "electron";
import { join } from "node:path";
import { Channels } from "../shared/ipc";

const BACKGROUND = "#1e1e1e";

export class SettingsWindow {
  private win: BrowserWindow | null = null;

  constructor(private readonly onCreated: (win: BrowserWindow) => void) {}

  /** Open (or focus) the settings window, optionally targeting a section. */
  open(section?: string | null): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.show();
      this.win.focus();
      this.win.webContents.send(Channels.settingsSection, section ?? null);
      return;
    }
    const isWin = process.platform === "win32";
    const win = new BrowserWindow({
      width: 820,
      height: 620,
      minWidth: 390,
      minHeight: 420,
      show: false,
      backgroundColor: BACKGROUND,
      autoHideMenuBar: true,
      title: "cmux Studio Settings",
      ...(isWin
        ? {
            titleBarStyle: "hidden" as const,
            titleBarOverlay: { color: BACKGROUND, symbolColor: "#d4d4d4", height: 36 },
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
    this.win = win;

    const hash = section ? `settings/${section}` : "settings";
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    if (devUrl) {
      void win.loadURL(`${devUrl}#${hash}`);
    } else {
      void win.loadFile(join(__dirname, "../renderer/index.html"), { hash });
    }

    win.once("ready-to-show", () => win.show());
    win.on("closed", () => {
      this.win = null;
    });
    this.onCreated(win);
  }

  isOpen(): boolean {
    return this.win !== null && !this.win.isDestroyed();
  }

  dispose(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}
