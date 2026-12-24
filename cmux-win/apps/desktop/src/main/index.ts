/**
 * Electron main entry. Boots the window(s), wires the terminal IPC +
 * SessionHost, starts the cmux-compatible control server, materializes the CLI
 * shims, and loads the renderer(s).
 *
 * M8 multi-window: a WindowManager owns every peer window (Ctrl+Shift+N /
 * palette "New Window"). Each window is its own renderer (own workspace store)
 * with its own control bridge; the control facade targets the FOCUSED window,
 * main services broadcast to all windows (each renderer filters to its own
 * surfaces/workspaces), notifications route to the owning window, and the
 * session snapshot persists ALL windows (windows[] wrapper) so a relaunch
 * brings every window back.
 */
import { app, ipcMain } from "electron";
import { join } from "node:path";
import { unlinkSync } from "node:fs";
import { err, ok, resolveSocketPassword } from "@cmux-win/control-protocol";
import { windowsRelayDir } from "@cmux-win/wsl";
import { WindowManager, type AppWindow } from "./window-manager";
import { RendererBridge } from "./control/renderer-bridge";
import { registerTerminalIpc } from "./ipc";
import { initShellIntegration } from "./shell-integration";
import { ensureCliShims } from "./cli-shims";
import { startControlServer, resolveServerSocketRef, type ControlPlane } from "./control/server";
import { AiSendQueue, OwnerInput } from "./control/ai-send";
import { NotificationService } from "./notifications/notification-service";
import { MetadataService } from "./metadata/metadata-service";
import { SessionManager } from "./session/session-manager";
import { WslService } from "./wsl/wsl-service";
import { AgentService } from "./agents/agent-service";
import { PanelService } from "./panels/panel-service";
import { CDPProxy } from "./panels/cdp-proxy";
import { FileService } from "./panels/file-service";
import { TopService } from "./panels/top-service";
import { claudeProfiles, watchTrustPrompt } from "./agents/delegate";
import { LimitFailover } from "./agents/limit-failover";
import { watchAccountMenu } from "./agents/account-menu";
import { PaneSleep, killTree, type PaneView } from "./agents/pane-sleep";
import { ChatBindingTracker, readParents } from "./agents/chat-binding";
import { readDianaUsage } from "./diana-usage";
import { FeedService } from "./panels/feed-service";
import { LayoutService } from "./panels/layout-service";
import { DockConfigService } from "./panels/dock-config";
import { ConfigService } from "./config/config-service";
import { EventService } from "./events/event-service";
import { SettingsWindow } from "./settings-window";
import { TrayManager } from "./platform/tray";
import { GlobalHotkey } from "./platform/global-hotkey";
import { installAppMenu } from "./platform/app-menu";
import { findThemeDir } from "./theme";
import { Channels } from "../shared/ipc";
import type { CmuxWinConfig } from "@cmux-win/config";

const wm = new WindowManager();
/** windowId → its control bridge (main<->renderer store). */
const bridges = new Map<string, RendererBridge>();

let controlPlane: ControlPlane | null = null;
let notifications: NotificationService | null = null;
let metadata: MetadataService | null = null;
let session: SessionManager | null = null;
let wsl: WslService | null = null;
let agents: AgentService | null = null;
let panels: PanelService | null = null;
let cdpProxy: CDPProxy | null = null;
let files: FileService | null = null;
let top: TopService | null = null;
let chats: ChatBindingTracker | null = null;
let failover: LimitFailover | null = null;
let paneSleep: PaneSleep | null = null;
let feed: FeedService | null = null;
let layouts: LayoutService | null = null;
let dockConfig: DockConfigService | null = null;
let config: ConfigService | null = null;
let events: EventService | null = null;
let settings: SettingsWindow | null = null;
let tray: TrayManager | null = null;
let globalHotkey: GlobalHotkey | null = null;
let quitting = false;
let aiSend: AiSendQueue | null = null;

/** The FOCUSED window's control bridge (facade/team/browser target). */
function focusedBridge(): RendererBridge | null {
  const w = wm.focused();
  return w ? bridges.get(w.id) ?? null : null;
}

/** A pane's visible screen as text, from whichever window holds it (null: none can say). */
async function paneScreen(surfaceId: string): Promise<string | null> {
  for (const bridge of bridges.values()) {
    try {
      const r = (await bridge.call("surface.screen", { surfaceId }, 2_000)) as { text?: unknown } | null;
      if (r && typeof r.text === "string") return r.text;
    } catch { /* that window is gone or busy: try the next */ }
  }
  return null;
}

/** What the window holding a pane knows about it, for pane sleep (null: no window can say). */
async function paneView(surfaceId: string): Promise<PaneView | null> {
  for (const bridge of bridges.values()) {
    try {
      const r = (await bridge.call("surface.sleepInfo", { surfaceId }, 2_000)) as PaneView | null;
      if (r) return r;
    } catch { /* that window is gone or busy: try the next */ }
  }
  return null;
}

function resolveRelayDir(): string {
  const override = process.env.CWINMUX_RELAY_DIR?.trim();
  if (override) return override;
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return windowsRelayDir(process.env.LOCALAPPDATA);
  }
  return join(app.getPath("userData"), "relay");
}

app.setAppUserModelId("com.cmuxwin.app");
// Keep DIANA's workspace snapshots separate from an already-running baseline build.
if (!app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", join(app.getPath("appData"), "DIANA"));
const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();
app.on("second-instance", () => {
  const win = wm.primary()?.win;
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
});

/** Show/hide the focused (or primary) window (tray / global-hotkey toggle). */
function toggleWindow(): void {
  const target = wm.focused() ?? wm.primary();
  if (target === undefined || target.win.isDestroyed()) return;
  const win = target.win;
  if (win.isVisible() && !win.isMinimized()) win.hide();
  else {
    win.show();
    win.focus();
  }
  tray?.refresh();
}

function newWorkspaceFromPlatform(): void {
  void focusedBridge()?.call("workspace.create", {}).catch(() => {});
}

function openSettings(section?: string): void {
  settings?.open(section ?? null);
}

function doQuit(): void {
  quitting = true;
  app.quit();
}

function applyConfigSideEffects(
  cfg: CmuxWinConfig,
  themeApply: (o: { theme?: string | null; fontFamily?: string | null; fontSize?: number | null }) => void,
): void {
  themeApply({
    theme: cfg.app.theme,
    fontFamily: cfg.terminal.fontFamily,
    fontSize: cfg.terminal.fontSize,
  });
  notifications?.applyConfig(cfg.notifications.suppressOnlyFocusedSurface);
  globalHotkey?.apply(cfg.shortcutBindings);
  tray?.refresh();
}

/** Load the renderer bundle into a window, tagging it with its `?w=<index>`. */
async function loadRenderer(appWindow: AppWindow): Promise<void> {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    const url = new URL(devUrl);
    url.searchParams.set("w", String(appWindow.index));
    await appWindow.win.loadURL(url.toString());
    if (appWindow.index === 0) appWindow.win.webContents.openDevTools({ mode: "detach" });
  } else {
    await appWindow.win.loadFile(join(__dirname, "../renderer/index.html"), {
      query: { w: String(appWindow.index) },
    });
  }
}

/** Per-window wiring: its control bridge + close-to-tray + renderer load. */
function wireWindow(appWindow: AppWindow): void {
  const bridge = new RendererBridge(appWindow.win);
  bridges.set(appWindow.id, bridge);

  appWindow.win.on("close", (e) => {
    if (quitting) return;
    // Close-to-tray only when this is the LAST window (else just close it).
    if (wm.count() === 1 && config?.current().app.closeToTray && tray?.isRegistered()) {
      e.preventDefault();
      appWindow.win.hide();
      tray?.refresh();
    }
  });
  appWindow.win.on("closed", () => {
    bridges.get(appWindow.id)?.dispose();
    bridges.delete(appWindow.id);
  });

  void loadRenderer(appWindow);
}

async function start(): Promise<void> {
  initShellIntegration();

  const shims = ensureCliShims();
  const socketRef = resolveServerSocketRef();
  const password = resolveSocketPassword(process.env);

  events = new EventService();
  wm.setLoader(wireWindow);

  // M9: agent-event Feed (broadcast + ring). Producers wired below.
  feed = new FeedService((ch, p) => wm.broadcast(ch, p));
  feed.setEventService(events);

  // Notifications: window-aware (focus gate + toast routing + broadcast).
  notifications = new NotificationService(wm);
  notifications.setEventService(events);
  notifications.setFeedService(feed);
  notifications.setBridgeResolver((windowId) => bridges.get(windowId) ?? null);

  metadata = new MetadataService((ch, p) => wm.broadcast(ch, p));
  ipcMain.handle(Channels.metadataGet, () => metadata?.all() ?? {});

  // Session persistence + restore. Determines how many windows to recreate.
  session = new SessionManager(metadata, wm);

  wsl = new WslService();
  wsl.registerIpc();

  agents = new AgentService((ch, p) => wm.broadcast(ch, p), notifications, app.getPath("userData"));
  agents.setEventService(events);
  agents.setFeedService(feed);

  // Owner typing per pane: `send --submit` waits instead of typing over unsent input.
  const ownerInput = new OwnerInput();
  // Terminal IPC (global handlers; broadcasts term events; binds surface→window).
  const registered = await registerTerminalIpc(
    wm,
    {
      shimsDir: shims.shimsDir,
      socketRef,
      password,
      getRelayPath: () => controlPlane?.relayPath ?? null,
    },
    notifications,
    metadata,
    agents,
    ownerInput,
    (id, data) => paneSleep?.input(id, data) ?? false,
  );
  const aiSendAgents = agents;
  aiSend = new AiSendQueue({
    write: (id, data) => registered.host.write(id, data),
    tap: (id, fn) => aiSendAgents.tap(id, fn),
    screen: (id) => paneScreen(id),
    alive: (id) => registered.host.has(id),
    setWaiting: (id, n) => aiSendAgents.setWaiting(id, n),
    input: ownerInput,
    hold: (id) => paneSleep?.holdSend(id) ?? false,
  });

  const themeDir = findThemeDir();
  config = new ConfigService(() => wm.all().map((w) => w.win), themeDir !== undefined ? { themeDir } : {});
  const themeApply = (o: { theme?: string | null; fontFamily?: string | null; fontSize?: number | null }) =>
    registered.theme.applyConfig(o);

  settings = new SettingsWindow((win) => config?.registerWindow(win));
  config.onChange((cfg) => applyConfigSideEffects(cfg, themeApply));

  // Create the window(s): one per restored window (≥1). Each loads its renderer.
  const windowCount = session.windowCount;
  for (let i = 0; i < windowCount; i += 1) wm.create(i);

  const primary = wm.primary()!;

  // Panels + CDP proxy are bound to the primary window (single-window in M8).
  panels = new PanelService(primary.win, {
    resourcesPath: process.resourcesPath,
    getTheme: () => registered.theme.current(),
  });
  panels.registerIpc();

  if (process.env.CWINMUX_CDP_PROXY === "1") {
    cdpProxy = new CDPProxy({ resolveTarget: () => panels?.currentBrowserWebContentsId() ?? null });
    void cdpProxy.start().catch((err) => console.error("[cmux-win] CDP proxy failed to start:", err));
  }

  // M9 panels: file explorer backend, task manager / top, saved layouts, dock config.
  files = new FileService();
  files.registerIpc();
  // Which Claude chat is open in each pane, so a restart resumes every chat.
  const accountsPath = join(app.getPath("userData"), "accounts.json");
  chats = new ChatBindingTracker(app.getPath("home"), () => registered.host.pids(), () => agents?.chatsChanged(), undefined,
    () => claudeProfiles(accountsPath).flatMap((p) => (p.configDir ? [p.configDir] : [])),
    () => claudeProfiles(accountsPath, "codex").flatMap((p) => (p.configDir ? [p.configDir] : [])));
  agents.setChatSource((surfaceId) => chats?.get(surfaceId) ?? null, (surfaceId) => chats?.codex(surfaceId) ?? null);
  agents.watchTranscripts(app.getPath("home"));
  chats.start();
  // Owner 2026-12-03: a pane whose account runs out carries on, by itself, on an account with room.
  const userData = app.getPath("userData");
  failover = new LimitFailover({
    home: app.getPath("home"),
    enabled: () => process.platform === "win32" && config?.current().app.autoFailover !== false,
    surfaces: () => [...registered.host.pids().keys()],
    chatOf: (id) => chats?.get(id) ?? null,
    statusOf: (id) => agents?.statusOf(id) ?? null,
    shellOf: (id) => registered.host.snapshot(id)?.shell,
    write: (id, data) => registered.host.write(id, data),
    setNote: (id, note) => agents?.setNote(id, note),
    profiles: () => claudeProfiles(join(userData, "accounts.json")),
    usage: (profile) => readDianaUsage(profile),
    present: (id, profile) => void focusedBridge()?.call("surface.present", { surfaceId: id, profile, moved: true }).catch(() => null),
    answerTrust: (id) => { if (agents) watchTrustPrompt(agents, (data) => registered.host.write(id, data), id); },
    answerAccount: (id) => (agents ? watchAccountMenu((fn) => agents!.tap(id, fn), (data) => registered.host.write(id, data)) : Promise.resolve("none")),
    pendingInput: (id) => ownerInput.hasUnsent(id),
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    logPath: join(userData, "limit-failover.log"),
    handledPath: join(userData, "limit-failover-handled.json"),
  });
  failover.start();
  // Owner 2026-12-14: an idle Claude pane gives its RAM back and comes back on Enter.
  paneSleep = new PaneSleep({
    home: app.getPath("home"),
    minutes: () => (process.platform === "win32" ? config?.current().app.sleepIdleMinutes ?? 30 : 0),
    surfaces: () => [...registered.host.pids().keys()],
    chatOf: (id) => chats?.get(id) ?? null,
    statusOf: (id) => agents?.shownStatusOf(id) ?? null,
    pendingInput: (id) => ownerInput.hasUnsent(id) || aiSend?.idle(id) === false,
    ownerIdleMs: (id) => ownerInput.idleFor(id),
    view: (id) => paneView(id),
    parents: readParents,
    write: (id, data) => registered.host.write(id, data),
    killTree,
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    publish: (id, info) => agents?.setSleeping(id, info),
    answerTrust: (id) => { if (agents) watchTrustPrompt(agents, (data) => registered.host.write(id, data), id); },
    logPath: join(userData, "sleeping-panes.md"),
  });
  paneSleep.start();
  ipcMain.on(Channels.agentSleepAction, (_e, surfaceId: unknown, action: unknown) => {
    if (typeof surfaceId !== "string") return;
    if (action === "wake") paneSleep?.wake(surfaceId); else if (action === "shell") paneSleep?.forget(surfaceId);
  });
  // Owner 2026-12-19: move a pane's chat to another account by hand (pane header, `cmux-win switch-account`).
  const switchAccount = async (surfaceId: string, account: string): Promise<string | null> => {
    if (!failover) return "ยังไม่พร้อม";
    // A sleeping pane would type its own resume line on the next Enter, on top of the moved chat.
    if (paneSleep?.isSleeping(surfaceId)) return "ช่องนี้หลับอยู่ กด Enter ปลุกก่อนแล้วค่อยสลับ";
    return failover.switchTo(surfaceId, account);
  };
  ipcMain.handle(Channels.agentSwitchAccount, (_e, surfaceId: unknown, account: unknown) =>
    typeof surfaceId === "string" && typeof account === "string" ? switchAccount(surfaceId, account) : "คำขอไม่ถูกต้อง");
  ipcMain.on(Channels.agentAnswerTrust, (_e, surfaceId: unknown) => {
    if (typeof surfaceId === "string" && agents) watchTrustPrompt(agents, (data) => registered.host.write(surfaceId, data), surfaceId);
  });
  top = new TopService(registered.host, focusedBridge);
  top.registerIpc();
  layouts = new LayoutService(app.getPath("userData"), focusedBridge);
  layouts.registerIpc();
  dockConfig = new DockConfigService();
  dockConfig.registerIpc();

  controlPlane = await startControlServer(
    wm,
    focusedBridge,
    registered.host,
    resolveRelayDir(),
    notifications,
    wsl,
    agents,
    panels,
    events,
    config,
    openSettings,
    top,
    layouts,
    aiSend,
  );
  controlPlane.server.register("agent.switch_account", async (params) => {
    const surfaceId = typeof params["surface_id"] === "string" ? params["surface_id"] : "";
    const account = typeof params["account"] === "string" ? params["account"] : "";
    const refused = await switchAccount(surfaceId, account);
    return refused === null ? ok({ surface_id: surfaceId, account }) : err("refused", refused, { surface_id: surfaceId });
  });

  ipcMain.on(Channels.settingsOpen, (_e, section: string | null) => openSettings(section ?? undefined));
  // M8: open a new peer window (Ctrl+Shift+N / palette / CLI window action).
  ipcMain.on(Channels.windowNew, () => wm.create());

  tray = new TrayManager(primary.win, {
    toggleWindow,
    newWorkspace: newWorkspaceFromPlatform,
    quit: doQuit,
  });
  tray.start();

  globalHotkey = new GlobalHotkey(toggleWindow);
  globalHotkey.apply(config.current().shortcutBindings);

  installAppMenu(primary.win, {
    openSettings: () => openSettings(),
    newWorkspace: newWorkspaceFromPlatform,
    quit: doQuit,
  });

  applyConfigSideEffects(config.current(), themeApply);
}

app.whenReady().then(() => { if (ownsInstance) return start(); }).catch((err) => {
  console.error("[cmux-win] failed to start:", err);
  app.quit();
});

app.on("before-quit", () => {
  quitting = true;
  session?.markCleanShutdown();
});

app.on("will-quit", () => {
  chats?.stop();
  failover?.stop();
  paneSleep?.stop();
  globalHotkey?.dispose();
  aiSend?.dispose();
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
  files?.dispose();
  files = null;
  top?.dispose();
  top = null;
  layouts?.dispose();
  layouts = null;
  feed?.dispose();
  feed = null;
  dockConfig?.dispose();
  dockConfig = null;
  for (const bridge of bridges.values()) bridge.dispose();
  bridges.clear();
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
  if (config?.current().app.closeToTray && tray?.isRegistered() && !quitting) return;
  if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
  if (wm.count() === 0) wm.create(0);
});
