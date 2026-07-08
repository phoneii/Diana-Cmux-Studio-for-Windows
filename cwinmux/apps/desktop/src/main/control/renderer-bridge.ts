/**
 * RendererBridge — the main-process side of the facade<->store bridge.
 *
 * The workspace/split state lives in the RENDERER's zustand store (the single
 * mutation path, per the shared-behavior policy), so control-socket commands
 * that read or mutate layout are forwarded to a window's renderer: main sends
 * `ctl:request {id, op, args}` over webContents, the renderer executes the
 * store action and replies on `ctl:response` with a plain-JSON result.
 * Correlation is by a GLOBAL monotonic id with a per-call timeout so a hung or
 * navigating renderer surfaces as an error instead of a stuck socket.
 *
 * M8 multi-window: there is one RendererBridge PER window. Response ids are
 * globally unique (module counter) and one SHARED `ctl:response` listener
 * dispatches each reply to the owning bridge's pending map — so disposing one
 * window's bridge never tears down another's routing.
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

/** Global pending map (id → call), shared across all window bridges. */
const globalPending = new Map<number, PendingCall>();
let globalNextId = 1;
let sharedListenerInstalled = false;

function ensureSharedListener(): void {
  if (sharedListenerInstalled) return;
  sharedListenerInstalled = true;
  ipcMain.on(Channels.ctlResponse, (_e, response: ControlBridgeResponse) => {
    const call = globalPending.get(response?.id);
    if (call === undefined) return;
    globalPending.delete(response.id);
    clearTimeout(call.timer);
    if (response.ok) call.resolve(response.result);
    else call.reject(new Error(response.error ?? "Bridge call failed"));
  });
}

export class RendererBridge {
  /** Ids this bridge owns (so dispose only rejects its own pending calls). */
  private readonly owned = new Set<number>();
  private disposed = false;

  constructor(private readonly win: BrowserWindow) {
    ensureSharedListener();
  }

  /** Invoke one renderer-store op; rejects on timeout / destroyed window. */
  call(op: ControlBridgeOp, args: Record<string, unknown> = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
    if (this.disposed || this.win.isDestroyed() || this.win.webContents.isDestroyed()) {
      return Promise.reject(new Error("Renderer unavailable"));
    }
    const id = globalNextId++;
    this.owned.add(id);
    const request: ControlBridgeRequest = { id, op, args };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        globalPending.delete(id);
        this.owned.delete(id);
        reject(new Error(`Renderer bridge timeout (${op})`));
      }, timeoutMs);
      globalPending.set(id, {
        resolve: (r) => {
          this.owned.delete(id);
          resolve(r);
        },
        reject: (e) => {
          this.owned.delete(id);
          reject(e);
        },
        timer,
      });
      this.win.webContents.send(Channels.ctlRequest, request);
    });
  }

  /** Convenience: current layout snapshot from the renderer store. */
  snapshot(): Promise<BridgeSnapshot> {
    return this.call("snapshot") as Promise<BridgeSnapshot>;
  }

  dispose(): void {
    this.disposed = true;
    for (const id of this.owned) {
      const call = globalPending.get(id);
      if (call === undefined) continue;
      clearTimeout(call.timer);
      call.reject(new Error("Bridge disposed"));
      globalPending.delete(id);
    }
    this.owned.clear();
  }
}
