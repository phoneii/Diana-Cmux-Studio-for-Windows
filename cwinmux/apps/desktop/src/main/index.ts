/**
 * Electron main entry. Boots one window, wires the terminal IPC + SessionHost,
 * and loads the renderer (Vite dev server when VITE_DEV_SERVER_URL is set,
 * otherwise the built bundle).
 */
import { app, BrowserWindow } from "electron";
import { join } from "node:path";
import { createMainWindow } from "./window";
import { registerTerminalIpc } from "./ipc";
import { initShellIntegration } from "./shell-integration";

// Single window for M0; multi-window arrives in M8.
let mainWindow: BrowserWindow | null = null;

async function start(): Promise<void> {
  // M1: materialize the OSC 133 shell-integration scripts once per app run
  // (userData/shell-integration, versioned; no-op when already current).
  initShellIntegration();

  mainWindow = createMainWindow();
  await registerTerminalIpc(mainWindow);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    // Built renderer sits next to the main bundle: dist/renderer/index.html.
    await mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

app.whenReady().then(start).catch((err) => {
  console.error("[cwinmux] failed to start:", err);
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void start();
});
