/**
 * RendererBridge — the main-process side of the facade<->store bridge.
 *
 * The workspace/split state lives in the RENDERER's zustand store (the single
 * mutation path, per the shared-behavior policy), so control-socket commands
 * that read or mutate layout are forwarded to the focused window's renderer:
 * main sends `ctl:request {id, op, args}` over webContents, the renderer
 * executes the store action and replies on `ctl:response` with a plain-JSON
 * result. Correlation is by monotonic id with a per-call timeout so a hung or
 * navigating renderer surfaces as an `unavailable` error instead of a stuck
 * socket connection.
 */
import { ipcMain, type BrowserWindow } from "electron";
import {
  Channels,
  type ControlBridgeOp,
  type ControlBridgeRequest,
  type ControlBridgeResponse,
  type BridgeSnapshot,
} from "../../shared/ipc";

const DEFAULT_TIMEOUT_MS = 5_000;

interface PendingCall {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class RendererBridge {
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;
  private disposed = false;

  constructor(private readonly win: BrowserWindow) {
    ipcMain.on(Channels.ctlResponse, (_e, response: ControlBridgeResponse) => {
      const call = this.pending.get(response?.id);
      if (call === undefined) return;
      this.pending.delete(response.id);
      clearTimeout(call.timer);
      if (response.ok) {
        call.resolve(response.result);
      } else {
        call.reject(new Error(response.error ?? "Bridge call failed"));
      }
    });
  }

  /** Invoke one renderer-store op; rejects on timeout / destroyed window. */
  call(op: ControlBridgeOp, args: Record<string, unknown> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
    if (this.disposed || this.win.isDestroyed() || this.win.webContents.isDestroyed()) {
      return Promise.reject(new Error("Renderer unavailable"));
    }
    const id = this.nextId++;
    const request: ControlBridgeRequest = { id, op, args };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Renderer bridge timeout (${op})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.win.webContents.send(Channels.ctlRequest, request);
    });
  }

  /** Convenience: current layout snapshot from the renderer store. */
  snapshot(): Promise<BridgeSnapshot> {
    return this.call("snapshot") as Promise<BridgeSnapshot>;
  }

  dispose(): void {
    this.disposed = true;
    for (const [id, call] of this.pending) {
      clearTimeout(call.timer);
      call.reject(new Error("Bridge disposed"));
      this.pending.delete(id);
    }
    ipcMain.removeAllListeners(Channels.ctlResponse);
  }
}
