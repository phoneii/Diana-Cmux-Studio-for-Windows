/**
 * Electron main entry. Boots one window, wires the terminal IPC + SessionHost,
 * starts the cmux-compatible control server (M2p2), materializes the CLI
 * shims, and loads the renderer (Vite dev server when VITE_DEV_SERVER_URL is
 * set, otherwise the built bundle).
 */
import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
import { resolveSocketPassword } from "@cwinmux/control-protocol";
import { windowsRelayDir } from "@cwinmux/wsl";
import { createMainWindow } from "./window";
import { registerTerminalIpc } from "./ipc";
import { initShellIntegration } from "./shell-integration";
import { ensureCliShims } from "./cli-shims";
import { startControlServer, resolveServerSocketRef, type ControlPlane } from "./control/server";
import { NotificationService } from "./notifications/notification-service";
import { MetadataService } from "./metadata/metadata-service";
import { SessionManager } from "./session/session-manager";
import { WslService } from "./wsl/wsl-service";
import { AgentService } from "./agents/agent-service";
import { PanelService } from "./panels/panel-service";
import { CDPProxy } from "./panels/cdp-proxy";
import { Channels } from "../shared/ipc";

// Single window for M0; multi-window arrives in M8.
let mainWindow: BrowserWindow | null = null;
let controlPlane: ControlPlane | null = null;
let notifications: NotificationService | null = null;
let metadata: MetadataService | null = null;
let session: SessionManager | null = null;
let wsl: WslService | null = null;
let agents: AgentService | null = null;
let panels: PanelService | null = null;
let cdpProxy: CDPProxy | null = null;

/**
 * Where the WSL relay files live (relay.json + relay.pw). Contract:
 *   win32:  %LOCALAPPDATA%\cwinmux\relay
 *   dev:    userData/relay  (sandbox userData-equivalent)
 * CWINMUX_RELAY_DIR overrides both (used by the e2e so it can read the file).
 */
function resolveRelayDir(): string {
  const override = process.env.CWINMUX_RELAY_DIR?.trim();
  if (override) return override;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return windowsRelayDir(process.env.LOCALAPPDATA);
  }
  return join(app.getPath("userData"), "relay");
}

// M3a: identify the app to Windows so notification toasts group under cwinmux
// in the Action Center (not "electron.app.*"). Must run before any toast.
app.setAppUserModelId("com.cwinmux.app");

async function start(): Promise<void> {
  // M1: materialize the OSC 133 shell-integration scripts once per app run
  // (userData/shell-integration, versioned; no-op when already current).
  initShellIntegration();

  // M2p2: bundled CLI shims (userData/cli-bin) + control-plane env config.
  // Resolved BEFORE terminal IPC registers so every spawn gets the env.
  const shims = ensureCliShims();
  const socketRef = resolveServerSocketRef();
  const password = resolveSocketPassword(process.env);

  mainWindow = createMainWindow();

  // M3a: notification state machine. Created before the terminal IPC so OSC
  // notifications and surface bindings route into it from the first spawn.
  notifications = new NotificationService(mainWindow);

  // M3b: sidebar metadata (git/PR/ports/cwd) — one hub for the app, subscribed
  // per workspace, fed by the PTY output tap in the terminal IPC.
  metadata = new MetadataService(mainWindow);
  ipcMain.handle(Channels.metadataGet, () => metadata?.all() ?? {});

  // M3b: session persistence + restore. Constructed BEFORE the renderer loads
  // so `session:get-restore` is answerable the moment the renderer boots.
  session = new SessionManager(metadata);

  // M4: WSL2 — distro enumeration (cached), shell catalog, wsl.* control
  // methods. Registers its renderer IPC before the renderer boots so the
  // shell picker can populate on first paint.
  wsl = new WslService();
  wsl.registerIpc();

  // M5: agent framework — per-surface detector + shared activity monitor fed
  // from the PTY tap, hook intake + install verbs (registered on the control
  // server below), and the resume-session index. Created before terminal IPC
  // so the detector taps from the first spawn.
  // defaultBridgeInstallPath appends `hooks/cwinmux-bridge.mjs` under this dir
  // (win) — pass the raw userData root, not a hooks subdir, to avoid doubling.
  agents = new AgentService(mainWindow, notifications, app.getPath("userData"));

  const registered = await registerTerminalIpc(
    mainWindow,
    {
      shimsDir: shims.shimsDir,
      socketRef,
      password,
      // Resolves lazily: the control server (which writes relay.json) starts
      // after terminal IPC registers, but always before the first spawn.
      getRelayPath: () => controlPlane?.relayPath ?? null,
    },
    notifications,
    metadata,
    agents,
  );

  // M6: composited WebContentsView panels (browser + reused markdown/diff
  // viewers). Created after terminal IPC so it can read the resolved theme;
  // its renderer IPC registers before the renderer boots so a restored panel
  // surface composites on first paint.
  panels = new PanelService(mainWindow, {
    resourcesPath: process.resourcesPath,
    getTheme: () => registered.theme.current(),
  });
  panels.registerIpc();

  // M6: opt-in passive CDP proxy (default OFF) so chrome-devtools-mcp can drive
  // the browser panes. Loopback-only + guarded (see cdp-proxy.ts security note).
  if (process.env.CWINMUX_CDP_PROXY === "1") {
    cdpProxy = new CDPProxy({
      resolveTarget: () => panels?.currentBrowserWebContentsId() ?? null,
    });
    void cdpProxy.start().catch((err) => {
      console.error("[cwinmux] CDP proxy failed to start:", err);
    });
  }

  // M2p2: control server (unix socket / named pipe), dispatching into the
  // renderer store over the facade bridge. Starts before the renderer loads
  // so the socket exists by the time the first shell can type `cwinmux`.
  // M3a: also registers the notification.* methods + hands over the bridge.
  controlPlane = await startControlServer(
    mainWindow,
    registered.host,
    resolveRelayDir(),
    notifications,
    wsl,
    agents,
    panels,
  );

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

app.on("before-quit", () => {
  // M3b: flush the latest session snapshot synchronously and drop the crash
  // marker so the next launch is not treated as unclean. The renderer has
  // already pushed its latest full snapshot (with scrollback) on the save
  // cadence + on pagehide, so flushSync here just persists what's pending.
  session?.markCleanShutdown();
});

app.on("will-quit", () => {
  // Best-effort, SYNCHRONOUS cleanup only: deferring quit with
  // preventDefault + async close + re-quit() stalls Electron's shutdown
  // (the re-issued quit never completes — observed under the e2e harness).
  // The unix socket file is unlinked synchronously here; a crash leftover is
  // handled anyway by the stale-socket unlink on next bind.
  session?.dispose();
  session = null;
  metadata?.dispose();
  metadata = null;
  notifications?.dispose();
  notifications = null;
  wsl?.dispose();
  wsl = null;
  agents?.dispose();
  agents = null;
  cdpProxy?.stop();
  cdpProxy = null;
  panels?.dispose();
  panels = null;
  const closing = controlPlane;
  controlPlane = null;
  if (closing !== null) {
    void closing.close().catch(() => {});
    if (closing.listener?.ref.kind === "unix") {
      try {
        unlinkSync(closing.listener.ref.path);
      } catch {
        /* already gone */
      }
    }
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void start();
});
