/**
 * Preload: the only bridge between the sandboxed renderer and main. Exposes a
 * typed, minimal terminal API on `window.cwinmux` via contextBridge. No Node
 * primitives leak into the renderer.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  Channels,
  type ControlBridgeRequest,
  type ControlBridgeResponse,
  type CwinmuxApi,
  type NotifAction,
  type NotifActionResult,
  type NotificationView,
  type NotifFocusPush,
  type RendererSpawnSpec,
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

const api: CwinmuxApi = {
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
};

contextBridge.exposeInMainWorld("cwinmux", api);
