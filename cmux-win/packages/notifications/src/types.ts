/**
 * @cmux-win/notifications — public types for the pure notification state machine.
 *
 * Model + semantics port cmux's Swift notification stack (behavioral spec
 * pinned at upstream `bd0b24b`):
 *   - Sources/TerminalNotificationStore.swift — record/coalesce/read lifecycle,
 *     `shouldSuppressExternalDelivery` focused-surface gate, focused-read
 *     indicator, mark-latest-as-oldest-unread ordering.
 *   - Sources/TerminalNotificationQueue.swift — per-(workspace,surface) burst
 *     coalescing (last-write-wins for the same key).
 *   - Sources/TerminalNotificationPolicy.swift — effect defaults (markUnread).
 *   - docs/notifications.md — suppression rules incl. `suppressOnlyFocusedSurface`.
 *
 * Coalescing/eviction mechanics also draw on wmux (openwong2kim) — see
 * ATTRIBUTION.md.
 */

/**
 * Where a notification came from. cmux tags agent notifications by transport;
 * cmux-win keeps the OSC family split (osc9/osc777/osc99) plus the control
 * socket (`cmux-win notify`) and direct agent hooks.
 */
export type NotificationSource =
  | "osc9"
  | "osc777"
  | "osc99"
  | "socket"
  | "agent-hook";

/**
 * One notification entry. Mirrors Swift `TerminalNotification`
 * ({id, tabId→workspaceId, surfaceId, title, subtitle, body, createdAt,
 * isRead}); `source` is the cmux-win addition and `read` is Swift's `isRead`.
 * A null `surfaceId` is a workspace-level notification (Swift allows
 * `surfaceId: nil`).
 */
export interface Notification {
  id: string;
  /** Owning workspace (`workspace:<n>`). Swift `tabId`. */
  workspaceId: string;
  /** Originating surface (`surface:<n>`), or null for a workspace-level note. */
  surfaceId: string | null;
  title: string;
  subtitle: string;
  body: string;
  source: NotificationSource;
  /** ms epoch (injectable clock). */
  createdAt: number;
  /** Swift `isRead`. */
  read: boolean;
}

/**
 * The live focus picture the store needs to decide suppression + auto-withdraw.
 * Assembled in the main process from the renderer store (active workspace +
 * per-workspace focused surface) and the Electron window's focus state.
 */
export interface FocusContext {
  /** Electron `BrowserWindow.isFocused()`. Swift `AppFocusState.isAppFocused()`. */
  windowFocused: boolean;
  /** The selected workspace (`workspace:<n>`) or null when none. */
  activeWorkspaceId: string | null;
  /** Focused surface id per workspace id. Swift `focusedSurfaceId(for:)`. */
  focusedSurfaceByWorkspace: Record<string, string | undefined>;
}

/**
 * Behavioral config. `suppressOnlyFocusedSurface` is the exact
 * docs/notifications.md flag (default false = legacy workspace-visibility
 * withdraw; true = withdraw only the exact focused surface).
 */
export interface NotificationConfig {
  suppressOnlyFocusedSurface: boolean;
  /** Stored-history cap. wmux uses 500; eviction prefers read entries. */
  capacity: number;
}

export const DEFAULT_CONFIG: NotificationConfig = {
  suppressOnlyFocusedSurface: false,
  capacity: 500,
};

/** Input to `add`. `markUnread` defaults true (Swift effect default). */
export interface AddInput {
  workspaceId: string;
  surfaceId?: string | null;
  title?: string;
  subtitle?: string;
  body?: string;
  source: NotificationSource;
  /** Swift `effects.markUnread`. false records the entry already-read. */
  markUnread?: boolean;
}

/**
 * Result of `add`. `suppressed` is Swift `shouldSuppressExternalDelivery`
 * (windowFocused && activeWorkspace && focusedSurface) — the notification is
 * still recorded but auto-read and silent. `shouldToast` gates the Electron
 * toast to unfocused-window deliveries (task M3a policy).
 */
export interface AddOutcome {
  notification: Notification;
  suppressed: boolean;
  shouldToast: boolean;
  /** How many older entries for the same (workspace,surface) it coalesced. */
  coalesced: number;
}

/** Per-workspace roll-up for the sidebar row (badge + latest-text metadata). */
export interface WorkspaceSummary {
  unread: number;
  latest: {
    title: string;
    body: string;
    createdAt: number;
  } | null;
}

/**
 * Serializable projection the store publishes to the renderer. All fields are
 * plain JSON (the store itself never touches Electron/React).
 */
export interface NotificationView {
  /** Newest-first (Swift inserts at index 0). */
  notifications: Notification[];
  unreadTotal: number;
  unreadByWorkspace: Record<string, number>;
  /** Surface ids that currently need an attention ring (unread + has surface). */
  attentionSurfaces: string[];
  /** Sidebar roll-up per workspace id. */
  workspaceSummaries: Record<string, WorkspaceSummary>;
}

/** Navigation target returned by jump/mark-oldest actions. */
export interface JumpTarget {
  workspaceId: string;
  surfaceId: string | null;
}
