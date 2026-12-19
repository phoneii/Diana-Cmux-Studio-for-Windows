/**
 * Preload: the only bridge between the sandboxed renderer and main. Exposes a
 * typed, minimal terminal API on `window.cwinmux` via contextBridge. No Node
 * primitives leak into the renderer.
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import {
  Channels,
  type AgentSessionEntry,
  type AgentStateView,
  type BrowserNavCommand,
  type BrowserSurfaceState,
  type ControlBridgeRequest,
  type ControlBridgeResponse,
  type CmuxWinApi,
  type DockConfig,
  type FsChangedEvent,
  type FsReadDirResult,
  type FeedItem,
  type LayoutMutationResult,
  type SavedLayoutInfo,
  type TopKillCommand,
  type TopSnapshot,
  type ConfigStatePayload,
  type ConfigWriteResult,
  type JsonValue,
  type LifecycleEventInput,
  type ThemeCatalogEntry,
  type PanelSyncItem,
  type MetadataSnapshot,
  type MetadataUpdate,
  type NotifAction,
  type NotifActionResult,
  type NotificationView,
  type NotifFocusPush,
  type RendererSpawnSpec,
  type RestorePayload,
  type SessionSnapshot,
  type ShellCatalogEntry,
  type SpawnResult,
  type StoredOscEvent,
  type SurfaceId,
  type TermDataEvent,
  type TermExitEvent,
  type TermNotificationEvent,
  type TermPromptMarkEvent,
  type TermTitleEvent,
  type ThemePayload,
} from "../shared/ipc";

/** Subscribe to a main->renderer channel; returns the unsubscribe. */
function on<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T): void => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: CmuxWinApi = {
  getDianaContext: () => ipcRenderer.invoke(Channels.dianaContext),
  saveDianaProfiles: (profiles) => ipcRenderer.invoke(Channels.dianaSaveProfiles, profiles),
  pickDirectory: () => ipcRenderer.invoke(Channels.dianaPickDirectory),
  getDianaUsage: (profile) => ipcRenderer.invoke(Channels.dianaUsage, profile),
  pickDianaAccount: () => ipcRenderer.invoke(Channels.dianaPickAccount),
  readClipboard: () => ipcRenderer.invoke(Channels.dianaReadClipboard),
  saveImage: (bytes, mime) => ipcRenderer.invoke(Channels.dianaSaveImage, bytes, mime),
  imageThumb: (path) => ipcRenderer.invoke(Channels.dianaImageThumb, path),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ""; } },
  platform: process.platform,

  spawn: (spec: RendererSpawnSpec): Promise<SpawnResult> =>
    ipcRenderer.invoke(Channels.spawn, spec),

  write: (surfaceId: SurfaceId, data: string): void => {
    ipcRenderer.send(Channels.write, surfaceId, data);
  },

  resize: (surfaceId: SurfaceId, cols: number, rows: number): void => {
    ipcRenderer.send(Channels.resize, surfaceId, cols, rows);
  },

  kill: (surfaceId: SurfaceId): void => {
    ipcRenderer.send(Channels.kill, surfaceId);
  },

  onData: (cb: (event: TermDataEvent) => void) => on(Channels.data, cb),
  onExit: (cb: (event: TermExitEvent) => void) => on(Channels.exit, cb),

  // M1: OSC-derived terminal events.
  onTitle: (cb: (event: TermTitleEvent) => void) => on(Channels.title, cb),
  onPromptMark: (cb: (event: TermPromptMarkEvent) => void) => on(Channels.promptMark, cb),
  onNotification: (cb: (event: TermNotificationEvent) => void) =>
    on(Channels.notification, cb),

  getOscEvents: (surfaceId: SurfaceId): Promise<StoredOscEvent[]> =>
    ipcRenderer.invoke(Channels.getOscEvents, surfaceId),

  // M1: web-links addon → OS browser (validated main-side; http/https only).
  openExternal: (url: string): void => {
    ipcRenderer.send(Channels.openExternal, url);
  },

  // M1: theme engine.
  getTheme: (): Promise<ThemePayload> => ipcRenderer.invoke(Channels.getTheme),
  onTheme: (cb: (payload: ThemePayload) => void) => on(Channels.theme, cb),

  // M2p2: control facade bridge (main asks; the renderer store answers).
  onControlRequest: (cb: (request: ControlBridgeRequest) => void) =>
    on(Channels.ctlRequest, cb),
  controlRespond: (response: ControlBridgeResponse): void => {
    ipcRenderer.send(Channels.ctlResponse, response);
  },

  // M3a: notifications.
  getNotifications: (): Promise<NotificationView> => ipcRenderer.invoke(Channels.notifGet),
  onNotifications: (cb: (view: NotificationView) => void) => on(Channels.notifState, cb),
  notifyAction: (action: NotifAction): Promise<NotifActionResult> =>
    ipcRenderer.invoke(Channels.notifAction, action),
  pushNotifFocus: (focus: NotifFocusPush): void => {
    ipcRenderer.send(Channels.notifFocus, focus);
  },

  // M3b: sidebar metadata.
  onMetadata: (cb: (update: MetadataUpdate) => void) => on(Channels.metadataUpdate, cb),
  getMetadata: (): Promise<Record<string, MetadataSnapshot>> =>
    ipcRenderer.invoke(Channels.metadataGet),

  // M3b: session persistence + restore.
  saveSession: (snapshot: SessionSnapshot): void => {
    ipcRenderer.send(Channels.sessionSave, snapshot);
  },
  getRestore: (): Promise<RestorePayload | null> => ipcRenderer.invoke(Channels.sessionGetRestore),

  // M4: WSL2 shell catalog.
  getShellCatalog: (): Promise<ShellCatalogEntry[]> => ipcRenderer.invoke(Channels.shellCatalogGet),

  // M5: agents.
  getAgentState: (): Promise<AgentStateView> => ipcRenderer.invoke(Channels.agentGetState),
  onAgentState: (cb: (view: AgentStateView) => void) => on(Channels.agentState, cb),
  listAgentSessions: (cwd: string | null): Promise<AgentSessionEntry[]> =>
    ipcRenderer.invoke(Channels.agentSessions, cwd),
  answerTrust: (surfaceId: string): void => ipcRenderer.send(Channels.agentAnswerTrust, surfaceId),
  sleepAction: (surfaceId: string, action: "wake" | "shell"): void => ipcRenderer.send(Channels.agentSleepAction, surfaceId, action),
  switchAccount: (surfaceId: string, account: string): Promise<string | null> => ipcRenderer.invoke(Channels.agentSwitchAccount, surfaceId, account),

  // M6: composited panels.
  syncPanels: (items: PanelSyncItem[]): void => {
    ipcRenderer.send(Channels.panelSync, items);
  },
  destroyPanel: (surfaceId: SurfaceId): void => {
    ipcRenderer.send(Channels.panelDestroy, surfaceId);
  },
  browserNavigate: (command: BrowserNavCommand): void => {
    ipcRenderer.send(Channels.browserNav, command);
  },
  onBrowserState: (cb: (state: BrowserSurfaceState) => void) => on(Channels.browserState, cb),
  getBrowserState: (surfaceId: SurfaceId): Promise<BrowserSurfaceState | null> =>
    ipcRenderer.invoke(Channels.browserGet, surfaceId),
  pickMarkdownFile: (): Promise<string | null> => ipcRenderer.invoke(Channels.markdownPick),

  // M7: config system.
  getConfig: (): Promise<ConfigStatePayload> => ipcRenderer.invoke(Channels.configGet),
  onConfig: (cb: (payload: ConfigStatePayload) => void) => on(Channels.configChanged, cb),
  setConfig: (path: string[], value: JsonValue): Promise<ConfigWriteResult> =>
    ipcRenderer.invoke(Channels.configSet, path, value),
  removeConfig: (path: string[]): Promise<ConfigWriteResult> =>
    ipcRenderer.invoke(Channels.configRemove, path),
  listThemes: (): Promise<ThemeCatalogEntry[]> => ipcRenderer.invoke(Channels.configListThemes),
  openSettings: (section?: string): void => {
    ipcRenderer.send(Channels.settingsOpen, section ?? null);
  },
  onSettingsSection: (cb: (section: string | null) => void) => on(Channels.settingsSection, cb),
  emitEvent: (event: LifecycleEventInput): void => {
    ipcRenderer.send(Channels.eventsEmit, event);
  },
  // M8: open a new peer app window (Ctrl+Shift+N / palette "New Window").
  newWindow: (): void => {
    ipcRenderer.send(Channels.windowNew);
  },

  // M9: right-sidebar Dock config.
  getDockConfig: (): Promise<DockConfig> => ipcRenderer.invoke(Channels.dockGet),

  // M9: file explorer.
  readDir: (path: string): Promise<FsReadDirResult> => ipcRenderer.invoke(Channels.fsReadDir, path),
  watchDirs: (dirs: string[]): void => {
    ipcRenderer.send(Channels.fsWatch, dirs);
  },
  onFsChanged: (cb: (event: FsChangedEvent) => void) => on(Channels.fsChanged, cb),

  // M9: task manager / top.
  getTop: (): Promise<TopSnapshot> => ipcRenderer.invoke(Channels.topGet),
  killTop: (command: TopKillCommand): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(Channels.topKill, command),

  // M9: feed.
  onFeed: (cb: (item: FeedItem) => void) => on(Channels.feedEvent, cb),
  getFeed: (): Promise<FeedItem[]> => ipcRenderer.invoke(Channels.feedGet),

  // M9: saved layouts.
  layoutSave: (name: string, workspaceId?: string): Promise<LayoutMutationResult> =>
    ipcRenderer.invoke(Channels.layoutSave, name, workspaceId ?? null),
  layoutList: (): Promise<SavedLayoutInfo[]> => ipcRenderer.invoke(Channels.layoutList),
  layoutOpen: (name: string): Promise<LayoutMutationResult> =>
    ipcRenderer.invoke(Channels.layoutOpen, name),
};

contextBridge.exposeInMainWorld("cwinmux", api);
