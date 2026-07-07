/**
 * BrowserWindow factory. Frameless-capable: on win32 we hide the native title
 * bar and use a titleBarOverlay (the real custom titlebar grows here later);
 * elsewhere we keep the default frame for dev ergonomics. Renderer is locked
 * down: contextIsolation on, sandbox on, nodeIntegration off.
 */
import { BrowserWindow } from "electron";
import { join } from "node:path";

const BACKGROUND = "#1e1e1e";

export function createMainWindow(): BrowserWindow {
  const isWin = process.platform === "win32";

  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 480,
    minHeight: 320,
    show: false,
    backgroundColor: BACKGROUND,
    autoHideMenuBar: true,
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

  win.once("ready-to-show", () => win.show());
  return win;
}
