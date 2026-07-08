/**
 * Electron main entry. Boots one window, wires the terminal IPC + SessionHost,
 * starts the cmux-compatible control server (M2p2), materializes the CLI
 * shims, and loads the renderer (Vite dev server when VITE_DEV_SERVER_URL is
 * set, otherwise the built bundle).
 *
 * M7 adds: the ConfigService (owner of cmux.json with live reload), the control
 * event bus (events.stream), the Settings window, and the platform integration
 * (tray, global show/hide hotkey, native app menu).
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
import { ConfigService } from "./config/config-service";
import { EventService } from "./events/event-service";
import { SettingsWindow } from "./settings-window";
import { TrayManager } from "./platform/tray";
import { GlobalHotkey } from "./platform/global-hotkey";
import { installAppMenu } from "./platform/app-menu";
import { findThemeDir } from "./theme";
import { Channels } from "../shared/ipc";
import type { CwinmuxConfig } from "@cwinmux/config";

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
let config: ConfigService | null = null;
let events: EventService | null = null;
let settings: SettingsWindow | null = null;
let tray: TrayManager | null = null;
let globalHotkey: GlobalHotkey | null = null;
/** Set once the user explicitly quits, so close-to-tray does not intercept. */
let quitting = false;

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

/** Show the window if hidden, otherwise hide it (tray / global-hotkey toggle). */
function toggleWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible() && !mainWindow.isMinimized()) {
    mainWindow.hide();
  } else {
    mainWindow.show();
    mainWindow.focus();
  }
  tray?.refresh();
}

/** New workspace through the single store mutation path (also fires events). */
function newWorkspaceFromPlatform(): void {
  void controlPlane?.bridge.call("workspace.create", {}).catch(() => {});
}

function openSettings(section?: string): void {
  settings?.open(section ?? null);
}

function doQuit(): void {
  quitting = true;
  app.quit();
}

/** Re-apply the resolved config to the live subsystems (theme/notif/hotkey). */
function applyConfigSideEffects(cfg: CwinmuxConfig, themeApply: (o: {
  theme?: string | null;
  fontFamily?: string | null;
  fontSize?: number | null;
}) => void): void {
  themeApply({
    theme: cfg.app.theme,
    fontFamily: cfg.terminal.fontFamily,
    fontSize: cfg.terminal.fontSize,
  });
  notifications?.applyConfig(cfg.notifications.suppressOnlyFocusedSurface);
  globalHotkey?.apply(cfg.shortcutBindings);
  tray?.refresh();
}

async function start(): Promise<void> {
  // M1: materialize the OSC 133 shell-integration scripts once per app run.
  initShellIntegration();

  // M2p2: bundled CLI shims (userData/cli-bin) + control-plane env config.
  const shims = ensureCliShims();
  const socketRef = resolveServerSocketRef();
  const password = resolveSocketPassword(process.env);

  // M7: the control event bus (owned before the server binds so the renderer's
  // lifecycle-emit IPC is answerable from the first paint).
  events = new EventService();

  mainWindow = createMainWindow();

  // M3a: notification state machine. Feeds the event bus (notification.*).
  notifications = new NotificationService(mainWindow);
  notifications.setEventService(events);

  // M3b: sidebar metadata (git/PR/ports/cwd).
  metadata = new MetadataService(mainWindow);
  ipcMain.handle(Channels.metadataGet, () => metadata?.all() ?? {});

  // M3b: session persistence + restore.
  session = new SessionManager(metadata);

  // M4: WSL2 — distro enumeration, shell catalog, wsl.* methods.
  wsl = new WslService();
  wsl.registerIpc();

  // M5: agent framework. Feeds the event bus (agent.status.changed).
  agents = new AgentService(mainWindow, notifications, app.getPath("userData"));
  agents.setEventService(events);

  const registered = await registerTerminalIpc(
    mainWindow,
    {
      shimsDir: shims.shimsDir,
      socketRef,
      password,
      getRelayPath: () => controlPlane?.relayPath ?? null,
    },
    notifications,
    metadata,
    agents,
  );

  // M7: config system. Owns cmux.json; live-reloads theme/notifications/
  // shortcuts/pane-borders. Created after the terminal IPC so registered.theme
  // exists to receive theme overrides.
  const themeDir = findThemeDir();
  config = new ConfigService(mainWindow, themeDir !== undefined ? { themeDir } : {});
  const themeApply = (o: { theme?: string | null; fontFamily?: string | null; fontSize?: number | null }) =>
    registered.theme.applyConfig(o);

  // M7: Settings window (lazy). Register each created window with ConfigService
  // so config pushes reach it.
  settings = new SettingsWindow((win) => config?.registerWindow(win));

  // Live-reload → subsystem side effects (theme/notifications/hotkey/tray).
  config.onChange((cfg) => applyConfigSideEffects(cfg, themeApply));

  // M6: composited WebContentsView panels.
  panels = new PanelService(mainWindow, {
    resourcesPath: process.resourcesPath,
    getTheme: () => registered.theme.current(),
  });
  panels.registerIpc();

  // M6: opt-in passive CDP proxy (default OFF).
  if (process.env.CWINMUX_CDP_PROXY === "1") {
    cdpProxy = new CDPProxy({
      resolveTarget: () => panels?.currentBrowserWebContentsId() ?? null,
    });
    void cdpProxy.start().catch((err) => {
      console.error("[cwinmux] CDP proxy failed to start:", err);
    });
  }

  // M2p2/M3a/M7: control server (shares the event bus + config methods).
  controlPlane = await startControlServer(
    mainWindow,
    registered.host,
    resolveRelayDir(),
    notifications,
    wsl,
    agents,
    panels,
    events,
    config,
    openSettings,
  );

  // M7: settings-open IPC (palette action / Ctrl+, / native menu route here).
  ipcMain.on(Channels.settingsOpen, (_e, section: string | null) => openSettings(section ?? undefined));

  // M7: platform integration (tray + global hotkey + native menu). All guarded
  // for headless/xvfb; the outcome is logged for the e2e test hook.
  tray = new TrayManager(mainWindow, {
    toggleWindow,
    newWorkspace: newWorkspaceFromPlatform,
    quit: doQuit,
  });
  tray.start();

  globalHotkey = new GlobalHotkey(toggleWindow);
  globalHotkey.apply(config.current().shortcutBindings);

  installAppMenu(mainWindow, {
    openSettings: () => openSettings(),
    newWorkspace: newWorkspaceFromPlatform,
    quit: doQuit,
  });

  // Close-to-tray: intercept the main window close when enabled.
  mainWindow.on("close", (e) => {
    if (quitting) return;
    if (config?.current().app.closeToTray && tray?.isRegistered()) {
      e.preventDefault();
      mainWindow?.hide();
      tray?.refresh();
    }
  });

  // Apply the initial config once (after all subsystems + hotkey exist).
  applyConfigSideEffects(config.current(), themeApply);

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    await mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

app.whenReady().then(start).catch((err) => {
  console.error("[cwinmux] failed to start:", err);
  app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  // M3b: flush the latest session snapshot + drop the crash marker.
  session?.markCleanShutdown();
});

app.on("will-quit", () => {
  // Best-effort SYNCHRONOUS cleanup only.
  globalHotkey?.dispose();
  globalHotkey = null;
  tray?.dispose();
  tray = null;
  settings?.dispose();
  settings = null;
  config?.dispose();
  config = null;
  events?.dispose();
  events = null;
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
  // M7: close-to-tray keeps the app resident (tray owns show/hide + quit).
  if (config?.current().app.closeToTray && tray?.isRegistered() && !quitting) return;
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) void start();
});
