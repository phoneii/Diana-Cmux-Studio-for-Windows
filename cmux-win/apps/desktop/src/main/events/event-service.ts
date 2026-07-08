/**
 * EventService — the main-process front door to the control event bus
 * (`events.stream` per docs/events.md, implemented in @cmux-win/control-protocol).
 *
 * The bus itself lives in the ControlServer; this service owns it before the
 * server exists (so the renderer's lifecycle-emit IPC is answerable from the
 * first paint) and hands it to the server at bind time. Emission sources:
 *   - renderer model lifecycle (workspace/surface create/close/select/focus)
 *     over the `events:emit` IPC — the single lifecycle path covering UI,
 *     keyboard, palette, and CLI/socket mutations (all go through the store);
 *   - main-owned services (notifications, agents) call `emit` directly.
 */
import { ipcMain } from "electron";
import { EventBus, type EventInput } from "@cmux-win/control-protocol";
import { Channels, type LifecycleEventInput } from "../../shared/ipc";

export class EventService {
  readonly bus = new EventBus();

  constructor() {
    ipcMain.on(Channels.eventsEmit, (_e, input: LifecycleEventInput) => {
      if (!input || typeof input.name !== "string") return;
      this.bus.emit({
        name: input.name,
        category: input.category ?? "workspace",
        source: "renderer.lifecycle",
        workspaceId: input.workspaceId ?? null,
        surfaceId: input.surfaceId ?? null,
        paneId: input.paneId ?? null,
        payload: input.payload ?? {},
      });
    });
  }

  /** Emit a main-sourced event (notifications, agents). */
  emit(input: EventInput): void {
    this.bus.emit(input);
  }

  dispose(): void {
    ipcMain.removeAllListeners(Channels.eventsEmit);
    this.bus.close();
  }
}
