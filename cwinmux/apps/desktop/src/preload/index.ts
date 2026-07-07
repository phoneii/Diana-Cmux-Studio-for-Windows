/**
 * Preload: the only bridge between the sandboxed renderer and main. Exposes a
 * typed, minimal terminal API on `window.cwinmux` via contextBridge. No Node
 * primitives leak into the renderer.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  Channels,
  type CwinmuxApi,
  type RendererSpawnSpec,
  type SpawnResult,
  type SurfaceId,
  type TermDataEvent,
  type TermExitEvent,
} from "../shared/ipc";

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

  onData: (cb: (event: TermDataEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: TermDataEvent): void => cb(payload);
    ipcRenderer.on(Channels.data, listener);
    return () => ipcRenderer.removeListener(Channels.data, listener);
  },

  onExit: (cb: (event: TermExitEvent) => void): (() => void) => {
    const listener = (_e: IpcRendererEvent, payload: TermExitEvent): void => cb(payload);
    ipcRenderer.on(Channels.exit, listener);
    return () => ipcRenderer.removeListener(Channels.exit, listener);
  },
};

contextBridge.exposeInMainWorld("cwinmux", api);
