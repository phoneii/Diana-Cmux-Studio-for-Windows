/**
 * Terminal IPC: wires renderer <-> SessionHost.
 *
 * Output batching: PTYs can emit many small chunks per frame. We coalesce
 * per-surface output and flush on a ~4ms timer so we send at most one
 * `term:data` IPC message per surface per flush window, keeping the IPC
 * message count (and renderer wakeups) sane under heavy output.
 *
 * The keystroke path is intentionally thin: renderer write -> ipcMain.on ->
 * host.write, with no buffering or state store in between.
 */
import { ipcMain, type BrowserWindow } from "electron";
import type { SessionEvents, SpawnSpec, SurfaceId } from "../../../../packages/pty/src/session-host";
import { Channels, type RendererSpawnSpec, type SpawnResult } from "../shared/ipc";
import { loadSessionHost, type LoadedHost } from "./session-host-loader";
import { resolveCommand } from "./shell-resolver";

const FLUSH_MS = 4;

export async function registerTerminalIpc(win: BrowserWindow): Promise<LoadedHost> {
  const pending = new Map<SurfaceId, { chunks: string[]; timer: NodeJS.Timeout | null }>();

  const send = (channel: string, payload: unknown): void => {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return;
    win.webContents.send(channel, payload);
  };

  const flush = (surfaceId: SurfaceId): void => {
    const buf = pending.get(surfaceId);
    if (!buf) return;
    if (buf.timer) {
      clearTimeout(buf.timer);
      buf.timer = null;
    }
    if (buf.chunks.length === 0) return;
    const data = buf.chunks.join("");
    buf.chunks = [];
    send(Channels.data, { surfaceId, data });
  };

  const events: SessionEvents = {
    onData(surfaceId, data) {
      let buf = pending.get(surfaceId);
      if (!buf) {
        buf = { chunks: [], timer: null };
        pending.set(surfaceId, buf);
      }
      buf.chunks.push(data);
      buf.timer ??= setTimeout(() => flush(surfaceId), FLUSH_MS);
    },
    onExit(surfaceId, exitCode) {
      flush(surfaceId); // drain buffered output before signalling exit
      pending.delete(surfaceId);
      send(Channels.exit, { surfaceId, exitCode });
    },
  };

  const loaded = await loadSessionHost(events);
  const { host } = loaded;

  ipcMain.handle(Channels.spawn, async (_e, spec: RendererSpawnSpec): Promise<SpawnResult> => {
    const command = resolveCommand(spec.shell);
    const full: SpawnSpec = { ...spec, command };
    return host.spawn(full);
  });

  ipcMain.on(Channels.write, (_e, surfaceId: SurfaceId, data: string) => {
    host.write(surfaceId, data);
  });

  ipcMain.on(Channels.resize, (_e, surfaceId: SurfaceId, cols: number, rows: number) => {
    host.resize(surfaceId, cols, rows);
  });

  ipcMain.on(Channels.kill, (_e, surfaceId: SurfaceId) => {
    void host.kill(surfaceId);
  });

  return loaded;
}
