/**
 * NotificationService — the main-process owner of cmux-win's notification state
 * machine (@cmux-win/notifications), cmux's signature feature on Windows.
 *
 * Responsibilities:
 *   - Feed OSC 9/777/99 notifications (from OscEventHub) and control-socket
 *     `cmux-win notify` (notification.create) into the pure store, attributing
 *     each to its owning workspace via the surface→workspace binding stamped
 *     at spawn.
 *   - Keep the store's FocusContext current: window focus from the
 *     BrowserWindow (focus/blur), active-workspace + focused-surface from the
 *     renderer's `notif:focus` pushes. The store uses this to auto-read
 *     focused-surface deliveries (Swift `shouldSuppressExternalDelivery`) and
 *     withdraw unread on focus change (docs/notifications.md).
 *   - Broadcast the serializable NotificationView to the renderer (coalesced
 *     to one push per animation frame) so rings/badges/panel stay live.
 *   - Deliver Electron toasts for unfocused-window deliveries; a toast click
 *     focuses the window + workspace + surface and marks the entry read.
 *   - Register the `notification.*` control-socket methods (unblocks the CLI's
 *     `notification.create`, and adds list/dismiss/mark_read).
 */
import { Notification as ElectronNotification, ipcMain } from "electron";
import {
  NotificationStore,
  type FocusContext,
  type NotificationSource,
} from "@cmux-win/notifications";
import { ok, err, type ControlServer } from "@cmux-win/control-protocol";
import type { JsonObject } from "@cmux-win/control-protocol";
import { Channels, type NotifAction, type NotifActionResult, type NotifFocusPush } from "../../shared/ipc";
import type { RendererBridge } from "../control/renderer-bridge";
import type { EventService } from "../events/event-service";
import type { WindowManager } from "../window-manager";

const BROADCAST_COALESCE_MS = 16;

function str(params: JsonObject, key: string): string | undefined {
  const v = params[key];
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

export class NotificationService {
  private readonly store: NotificationStore;
  /** surfaceId → owning workspaceId (stamped at spawn; drives attribution). */
  private readonly surfaceWorkspace = new Map<string, string>();
  private rendererFocus: NotifFocusPush = {
    activeWorkspaceId: null,
    focusedSurfaceByWorkspace: {},
  };
  /** Resolves a window's control bridge for toast-click navigation. */
  private bridgeFor: (windowId: string) => RendererBridge | null = () => null;
  private broadcastTimer: NodeJS.Timeout | null = null;
  private events: EventService | null = null;

  constructor(private readonly windows: WindowManager) {
    this.store = new NotificationStore();

    // Window focus (any window) is part of the suppression gate.
    this.windows.onFocusChange(() => this.syncFocus());

    // Any store mutation (add / withdraw / mark-read) → push the fresh view.
    this.store.subscribe(() => this.scheduleBroadcast());

    ipcMain.handle(Channels.notifGet, () => this.store.view());
    ipcMain.handle(Channels.notifAction, (_e, action: NotifAction) => this.handleAction(action));
    ipcMain.on(Channels.notifFocus, (_e, focus: NotifFocusPush) => {
      this.rendererFocus = {
        activeWorkspaceId: focus?.activeWorkspaceId ?? null,
        focusedSurfaceByWorkspace: focus?.focusedSurfaceByWorkspace ?? {},
      };
      this.syncFocus();
    });
  }

  /** Wire the per-window bridge resolver (for toast-click navigation). */
  setBridgeResolver(resolver: (windowId: string) => RendererBridge | null): void {
    this.bridgeFor = resolver;
  }

  /** Wire the event bus so store mutations publish notification.* events. */
  setEventService(events: EventService): void {
    this.events = events;
  }

  /** M9: mirror created notifications into the agent-event Feed. */
  private feed: import("../panels/feed-service").FeedService | null = null;
  setFeedService(feed: import("../panels/feed-service").FeedService): void {
    this.feed = feed;
  }
  private pushFeed(workspaceId: string, surfaceId: string | null, title: string, body: string): void {
    this.feed?.push({
      kind: "notification",
      agentId: null,
      agentName: null,
      title: title.trim().length > 0 ? title : "Notification",
      body: body.trim().length > 0 ? body : null,
      surfaceId,
      workspaceId,
      actionable: false,
    });
  }

  /** M7: apply the notifications section of cmux.json (live-reloadable). */
  applyConfig(suppressOnlyFocusedSurface: boolean): void {
    this.store.setConfig({ suppressOnlyFocusedSurface });
    // Re-run the focus withdraw with the new policy so a flip takes effect now.
    this.syncFocus();
  }

  private emitCreated(created: { id: string; workspaceId: string; surfaceId: string | null }): void {
    this.events?.emit({
      name: "notification.created",
      category: "notification",
      source: "notification.store",
      workspaceId: created.workspaceId,
      surfaceId: created.surfaceId,
      payload: { notification_id: created.id },
    });
  }

  // ── surface binding (called from the terminal IPC on spawn/exit) ─────────

  bindSurface(surfaceId: string, workspaceId: string | undefined): void {
    if (workspaceId) this.surfaceWorkspace.set(surfaceId, workspaceId);
  }

  unbindSurface(surfaceId: string): void {
    this.surfaceWorkspace.delete(surfaceId);
  }

  // ── ingestion ────────────────────────────────────────────────────────

  /** OSC 9/777/99 notification observed on a surface's PTY output. */
  handleOscNotification(
    surfaceId: string,
    source: NotificationSource,
    title: string | null,
    body: string,
  ): void {
    const workspaceId = this.surfaceWorkspace.get(surfaceId);
    if (!workspaceId) return; // unknown surface (raced spawn/exit) — drop
    const outcome = this.store.add({
      workspaceId,
      surfaceId,
      title: title ?? "",
      body,
      source,
    });
    this.maybeToast(outcome.notification.id, outcome.shouldToast);
    this.emitCreated({ id: outcome.notification.id, workspaceId, surfaceId });
    this.pushFeed(workspaceId, surfaceId, title ?? "", body);
  }

  /** Control-socket `cmux-win notify` (notification.create). */
  createFromSocket(input: {
    title: string;
    subtitle: string;
    body: string;
    workspaceId?: string;
    surfaceId?: string;
  }): { id: string; workspaceId: string; surfaceId: string | null } | null {
    let workspaceId = input.workspaceId;
    const surfaceId = input.surfaceId ?? null;
    // Attribution precedence: explicit workspace > surface's owning workspace
    // > the renderer's active workspace (a notify from outside any pane).
    if (workspaceId === undefined && surfaceId !== null) {
      workspaceId = this.surfaceWorkspace.get(surfaceId);
    }
    if (workspaceId === undefined) {
      workspaceId = this.rendererFocus.activeWorkspaceId ?? undefined;
    }
    if (workspaceId === undefined) return null;
    const outcome = this.store.add({
      workspaceId,
      surfaceId,
      title: input.title,
      subtitle: input.subtitle,
      body: input.body,
      source: "socket",
    });
    this.maybeToast(outcome.notification.id, outcome.shouldToast);
    this.emitCreated({ id: outcome.notification.id, workspaceId, surfaceId });
    return {
      id: outcome.notification.id,
      workspaceId,
      surfaceId,
    };
  }

  /**
   * M5: an agent-hook / agent-status notification (turn-complete, needs-input,
   * push). Attribution mirrors `createFromSocket` (explicit workspace > the
   * surface's owning workspace > the renderer's active workspace) but the entry
   * carries the `agent-hook` source so the UI/history can distinguish it.
   */
  createAgentNotification(input: {
    title: string;
    body: string;
    workspaceId?: string;
    surfaceId?: string;
  }): { id: string; workspaceId: string; surfaceId: string | null } | null {
    let workspaceId = input.workspaceId;
    const surfaceId = input.surfaceId ?? null;
    if (workspaceId === undefined && surfaceId !== null) {
      workspaceId = this.surfaceWorkspace.get(surfaceId);
    }
    if (workspaceId === undefined) {
      workspaceId = this.rendererFocus.activeWorkspaceId ?? undefined;
    }
    if (workspaceId === undefined) return null;
    const outcome = this.store.add({
      workspaceId,
      surfaceId,
      title: input.title,
      body: input.body,
      source: "agent-hook",
    });
    this.maybeToast(outcome.notification.id, outcome.shouldToast);
    this.emitCreated({ id: outcome.notification.id, workspaceId, surfaceId });
    return { id: outcome.notification.id, workspaceId, surfaceId };
  }

  // ── control-socket methods ───────────────────────────────────────────

  /** Register the `notification.*` v2 methods on the control server. */
  registerSocketMethods(server: ControlServer): void {
    server.register("notification.create", (params) => {
      const title = str(params, "title") ?? "Notification";
      const subtitle = str(params, "subtitle") ?? "";
      const body = str(params, "body") ?? "";
      const created = this.createFromSocket({
        title,
        subtitle,
        body,
        ...(str(params, "workspace_id") !== undefined ? { workspaceId: str(params, "workspace_id")! } : {}),
        ...(str(params, "surface_id") !== undefined ? { surfaceId: str(params, "surface_id")! } : {}),
      });
      if (created === null) {
        return err("invalid_state", "No workspace to attribute the notification to");
      }
      return ok({
        notification_id: created.id,
        notification_ref: created.id,
        workspace_id: created.workspaceId,
        workspace_ref: created.workspaceId,
        surface_id: created.surfaceId,
        surface_ref: created.surfaceId,
      });
    });

    server.register("notification.list", () =>
      ok({
        notifications: this.store.list().map((n) => ({
          id: n.id,
          ref: n.id,
          workspace_id: n.workspaceId,
          workspace_ref: n.workspaceId,
          surface_id: n.surfaceId,
          surface_ref: n.surfaceId,
          title: n.title,
          subtitle: n.subtitle,
          body: n.body,
          source: n.source,
          created_at: n.createdAt,
          read: n.read,
        })),
        unread_count: this.store.unreadCount(),
      }),
    );

    server.register("notification.dismiss", (params) => {
      if (params["all_read"] === true) {
        for (const n of this.store.list()) {
          if (n.read) this.store.dismiss(n.id);
        }
        return ok({ dismissed: true });
      }
      const id = str(params, "id");
      if (id === undefined) return err("invalid_params", "Missing id or all_read");
      return this.store.dismiss(id)
        ? ok({ dismissed: true, notification_id: id })
        : err("not_found", "Notification not found", { notification_id: id });
    });

    server.register("notification.mark_read", (params) => {
      if (params["all"] === true) {
        this.store.markAllRead();
        return ok({ marked: true });
      }
      const id = str(params, "id");
      if (id !== undefined) {
        return this.store.markRead(id)
          ? ok({ marked: true, notification_id: id })
          : err("not_found", "Notification not found", { notification_id: id });
      }
      const workspaceId = str(params, "workspace_id");
      if (workspaceId !== undefined) {
        const surfaceId = str(params, "surface_id");
        if (surfaceId !== undefined) this.store.markReadForSurface(workspaceId, surfaceId);
        else this.store.markReadForWorkspace(workspaceId);
        return ok({ marked: true, workspace_id: workspaceId, workspace_ref: workspaceId });
      }
      return err("invalid_params", "Missing id, workspace_id, or all");
    });
  }

  // ── renderer-driven actions ──────────────────────────────────────────

  private handleAction(action: NotifAction): NotifActionResult {
    switch (action.type) {
      case "markRead":
        this.store.markRead(action.id);
        break;
      case "markAllRead":
        this.store.markAllRead();
        break;
      case "markReadForWorkspace":
        this.store.markReadForWorkspace(action.workspaceId);
        break;
      case "markReadForSurface":
        this.store.markReadForSurface(action.workspaceId, action.surfaceId);
        break;
      case "dismiss":
        this.store.dismiss(action.id);
        break;
      case "clear":
        this.store.clear();
        break;
      case "jumpToLatestUnread": {
        const n = this.store.jumpToLatestUnread();
        return {
          view: this.store.view(),
          jump: n ? { workspaceId: n.workspaceId, surfaceId: n.surfaceId } : null,
        };
      }
      case "jumpToOldestUnread": {
        const n = this.store.jumpToOldestUnread();
        return {
          view: this.store.view(),
          jump: n ? { workspaceId: n.workspaceId, surfaceId: n.surfaceId } : null,
        };
      }
      case "markOldestUnreadAndJumpNext": {
        const jump = this.store.markLatestAsOldestUnread();
        return { view: this.store.view(), jump };
      }
    }
    return { view: this.store.view() };
  }

  // ── toast ────────────────────────────────────────────────────────────

  private maybeToast(id: string, shouldToast: boolean): void {
    if (!shouldToast) return;
    if (!ElectronNotification.isSupported()) return;
    const n = this.store.get(id);
    if (n === null) return;
    const toast = new ElectronNotification({
      title: n.title || "cmux-win",
      body: n.body,
      ...(n.subtitle ? { subtitle: n.subtitle } : {}),
    });
    toast.on("click", () => {
      void this.focusNotification(n.id, n.workspaceId, n.surfaceId);
    });
    try {
      toast.show();
    } catch {
      /* no notification daemon (e.g. headless Linux) — non-fatal */
    }
  }

  /** Toast click: raise the OWNING window, navigate to the surface, mark read. */
  private async focusNotification(
    id: string,
    workspaceId: string,
    surfaceId: string | null,
  ): Promise<void> {
    // Route to the window that owns the surface (M8 multi-window); fall back to
    // the focused/primary window when the surface isn't tracked (socket notify).
    const owner =
      (surfaceId !== null ? this.windows.windowForSurface(surfaceId) : undefined) ??
      this.windows.focused() ??
      this.windows.primary();
    if (owner !== undefined && !owner.win.isDestroyed()) {
      if (owner.win.isMinimized()) owner.win.restore();
      owner.win.show();
      owner.win.focus();
    }
    this.store.markRead(id);
    const bridge = owner !== undefined ? this.bridgeFor(owner.id) : null;
    if (bridge === null) return;
    try {
      if (surfaceId !== null) {
        await bridge.call("surface.focus", { surfaceId });
      } else {
        await bridge.call("workspace.select", { workspaceId });
      }
    } catch {
      /* renderer unavailable — the mark-read + window focus still apply */
    }
  }

  // ── broadcast ────────────────────────────────────────────────────────

  private syncFocus(): void {
    const windowFocused = this.windows.anyFocused();
    const ctx: FocusContext = {
      windowFocused,
      activeWorkspaceId: this.rendererFocus.activeWorkspaceId,
      focusedSurfaceByWorkspace: this.rendererFocus.focusedSurfaceByWorkspace,
    };
    this.store.setFocus(ctx);
  }

  private scheduleBroadcast(): void {
    if (this.broadcastTimer !== null) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this.broadcast();
    }, BROADCAST_COALESCE_MS);
  }

  private broadcast(): void {
    // M8: push to every window; each renderer filters the view to notifications
    // for workspaces it owns (surface/workspace ids are disjoint per window).
    this.windows.broadcast(Channels.notifState, this.store.view());
  }

  dispose(): void {
    if (this.broadcastTimer !== null) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    ipcMain.removeHandler(Channels.notifGet);
    ipcMain.removeHandler(Channels.notifAction);
    ipcMain.removeAllListeners(Channels.notifFocus);
  }
}
