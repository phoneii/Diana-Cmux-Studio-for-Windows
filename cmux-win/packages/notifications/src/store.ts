/**
 * NotificationStore — the pure, deterministic notification state machine.
 *
 * No Electron, no React, no wall-clock: a clock + id factory are injected so
 * the whole lifecycle is exhaustively unit-testable. Ports cmux's Swift
 * semantics (citations inline); coalescing/eviction also draw on wmux
 * (openwong2kim `notificationSlice.ts`). See types.ts + ATTRIBUTION.md.
 *
 * Invariants encoded:
 *   - Newest-first list; `add` inserts at index 0 (Swift `insert(at: 0)`).
 *   - Per-(workspaceId, surfaceId) coalescing: a new entry REPLACES all older
 *     entries for the same key (Swift `recordNotification` removeAll + insert;
 *     Queue last-write-wins). A burst of N for one key collapses to 1.
 *   - Focused-surface suppression: `windowFocused && activeWorkspace &&
 *     focusedSurface` records the entry already-read and never toasts
 *     (Swift `shouldSuppressExternalDelivery`, folded into read state so the
 *     focused surface shows no unread attention — docs/notifications.md
 *     auto-withdraw-of-the-focused-surface intent).
 *   - Auto-withdraw on focus change, scoped by `suppressOnlyFocusedSurface`
 *     (docs/notifications.md): true → only the exact focused surface; false
 *     (legacy) → the whole newly-active workspace.
 */
import {
  DEFAULT_CONFIG,
  type AddInput,
  type AddOutcome,
  type FocusContext,
  type JumpTarget,
  type Notification,
  type NotificationConfig,
  type NotificationView,
  type WorkspaceSummary,
} from "./types.js";

export interface NotificationStoreOptions {
  /** Injectable clock (ms epoch). Defaults to `Date.now`. */
  clock?: () => number;
  /** Injectable id factory. Defaults to a monotonic `notif:<n>`. */
  idFactory?: () => string;
  config?: Partial<NotificationConfig>;
  /** Initial focus picture (defaults to "nothing focused, window blurred"). */
  focus?: FocusContext;
}

const EMPTY_FOCUS: FocusContext = {
  windowFocused: false,
  activeWorkspaceId: null,
  focusedSurfaceByWorkspace: {},
};

export class NotificationStore {
  /** Newest-first. */
  private items: Notification[] = [];
  private focus: FocusContext;
  private config: NotificationConfig;
  private readonly clock: () => number;
  private readonly idFactory: () => string;
  private seq = 0;
  /** Bumped on every mutation so subscribers can dedupe/coalesce pushes. */
  private revision = 0;
  private readonly listeners = new Set<() => void>();

  constructor(options: NotificationStoreOptions = {}) {
    this.clock = options.clock ?? (() => Date.now());
    this.idFactory =
      options.idFactory ??
      (() => {
        this.seq += 1;
        return `notif:${this.seq}`;
      });
    this.config = { ...DEFAULT_CONFIG, ...(options.config ?? {}) };
    this.focus = options.focus ?? { ...EMPTY_FOCUS, focusedSurfaceByWorkspace: {} };
  }

  // ── config / focus ─────────────────────────────────────────────────────

  setConfig(patch: Partial<NotificationConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  getConfig(): NotificationConfig {
    return { ...this.config };
  }

  /**
   * Update the focus picture and auto-withdraw (mark read) the notifications
   * the newly-focused target should clear. Mirrors cmux's banner withdraw on
   * workspace-visible/surface-focus, scoped by `suppressOnlyFocusedSurface`.
   * Returns true if anything changed (focus or read state).
   */
  setFocus(next: FocusContext): boolean {
    const focusChanged =
      this.focus.windowFocused !== next.windowFocused ||
      this.focus.activeWorkspaceId !== next.activeWorkspaceId ||
      !sameFocusMap(this.focus.focusedSurfaceByWorkspace, next.focusedSurfaceByWorkspace);
    this.focus = {
      windowFocused: next.windowFocused,
      activeWorkspaceId: next.activeWorkspaceId,
      focusedSurfaceByWorkspace: { ...next.focusedSurfaceByWorkspace },
    };

    let readChanged = false;
    if (next.windowFocused && next.activeWorkspaceId !== null) {
      const wsId = next.activeWorkspaceId;
      const focusedSurface = next.focusedSurfaceByWorkspace[wsId];
      readChanged = this.withdrawForFocus(wsId, focusedSurface);
    }
    if (focusChanged || readChanged) this.bump();
    return focusChanged || readChanged;
  }

  private withdrawForFocus(wsId: string, focusedSurface: string | undefined): boolean {
    let changed = false;
    for (const n of this.items) {
      if (n.read || n.workspaceId !== wsId) continue;
      if (this.config.suppressOnlyFocusedSurface) {
        // Only the exact focused surface (or a workspace-level note) clears.
        const isFocused = n.surfaceId === null || n.surfaceId === focusedSurface;
        if (!isFocused) continue;
      }
      n.read = true;
      changed = true;
    }
    return changed;
  }

  // ── add ──────────────────────────────────────────────────────────────

  add(input: AddInput): AddOutcome {
    const wsId = input.workspaceId;
    const sId = input.surfaceId ?? null;
    const now = this.clock();
    const markUnread = input.markUnread ?? true;

    const suppressed = this.isSuppressed(wsId, sId);
    // Suppressed (focused surface, window focused) => auto-read. Otherwise the
    // Swift default: recorded unread unless the caller set markUnread=false.
    const read = suppressed || !markUnread;

    // Per-key coalescing: drop older entries for the same (workspace, surface).
    // Swift recordNotification removes all existing matches before inserting;
    // the Queue collapses a same-key burst last-write-wins.
    let coalesced = 0;
    this.items = this.items.filter((n) => {
      const match = n.workspaceId === wsId && n.surfaceId === sId;
      if (match) coalesced += 1;
      return !match;
    });

    const notification: Notification = {
      id: this.idFactory(),
      workspaceId: wsId,
      surfaceId: sId,
      title: input.title ?? "",
      subtitle: input.subtitle ?? "",
      body: input.body ?? "",
      source: input.source,
      createdAt: now,
      read,
    };
    this.items.unshift(notification);
    this.evict();
    this.bump();

    return {
      notification,
      suppressed,
      // Toast only for unfocused-window deliveries (task M3a policy); a
      // suppressed (focused) notification never toasts.
      shouldToast: !this.focus.windowFocused && !suppressed,
      coalesced,
    };
  }

  /** Swift `shouldSuppressExternalDelivery`: window focused, workspace active,
   *  surface focused (a null surface counts as focused, matching Swift). */
  private isSuppressed(wsId: string, sId: string | null): boolean {
    if (!this.focus.windowFocused) return false;
    if (this.focus.activeWorkspaceId !== wsId) return false;
    if (sId === null) return true;
    return this.focus.focusedSurfaceByWorkspace[wsId] === sId;
  }

  /** wmux eviction: over capacity, drop the oldest READ entry, else the oldest. */
  private evict(): void {
    while (this.items.length > this.config.capacity) {
      let idx = -1;
      for (let i = this.items.length - 1; i >= 0; i -= 1) {
        if (this.items[i]!.read) {
          idx = i;
          break;
        }
      }
      if (idx === -1) idx = this.items.length - 1;
      this.items.splice(idx, 1);
    }
  }

  // ── read lifecycle ─────────────────────────────────────────────────────

  markRead(id: string): boolean {
    const n = this.items.find((x) => x.id === id);
    if (!n || n.read) return false;
    n.read = true;
    this.bump();
    return true;
  }

  markUnread(id: string): boolean {
    const n = this.items.find((x) => x.id === id);
    if (!n || !n.read) return false;
    n.read = false;
    this.bump();
    return true;
  }

  markAllRead(): void {
    let changed = false;
    for (const n of this.items) {
      if (!n.read) {
        n.read = true;
        changed = true;
      }
    }
    if (changed) this.bump();
  }

  markReadForWorkspace(workspaceId: string): void {
    let changed = false;
    for (const n of this.items) {
      if (n.workspaceId === workspaceId && !n.read) {
        n.read = true;
        changed = true;
      }
    }
    if (changed) this.bump();
  }

  markReadForSurface(workspaceId: string, surfaceId: string | null): void {
    let changed = false;
    for (const n of this.items) {
      if (n.workspaceId === workspaceId && n.surfaceId === surfaceId && !n.read) {
        n.read = true;
        changed = true;
      }
    }
    if (changed) this.bump();
  }

  /** Remove one entry entirely (Swift `remove(id:)` / CLI dismiss). */
  dismiss(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((n) => n.id !== id);
    if (this.items.length === before) return false;
    this.bump();
    return true;
  }

  /** Remove every entry (Swift `clearAll`). */
  clear(): void {
    if (this.items.length === 0) return;
    this.items = [];
    this.bump();
  }

  // ── navigation ────────────────────────────────────────────────────────

  /** Cmd+Shift+U — the most-recent unread (first unread, newest-first). */
  jumpToLatestUnread(): Notification | null {
    return this.items.find((n) => !n.read) ?? null;
  }

  /** The oldest unread (last unread in newest-first order). */
  jumpToOldestUnread(): Notification | null {
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      if (!this.items[i]!.read) return this.items[i]!;
    }
    return null;
  }

  /**
   * Ctrl+Cmd+U (`markOldestUnreadAndJumpNext`) — mark the CURRENT item (the
   * newest notification) as the oldest unread, then hand back the next latest
   * unread to jump to. Mirrors Swift `markLatestNotificationAsOldestUnread`:
   * pull the latest, force unread, reinsert just after the current oldest
   * unread (so it becomes the new oldest unread).
   */
  markLatestAsOldestUnread(): JumpTarget | null {
    const latest = this.items[0];
    if (!latest) return null;
    this.items.shift();
    latest.read = false;
    let insertAt = this.items.length;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      if (!this.items[i]!.read) {
        insertAt = i + 1;
        break;
      }
      if (i === 0) insertAt = 0;
    }
    this.items.splice(insertAt, 0, latest);
    this.bump();
    const target = this.jumpToLatestUnread();
    return target ? { workspaceId: target.workspaceId, surfaceId: target.surfaceId } : null;
  }

  // ── queries ────────────────────────────────────────────────────────────

  list(): Notification[] {
    return this.items.map((n) => ({ ...n }));
  }

  get(id: string): Notification | null {
    const n = this.items.find((x) => x.id === id);
    return n ? { ...n } : null;
  }

  unreadCount(): number {
    return this.items.reduce((acc, n) => acc + (n.read ? 0 : 1), 0);
  }

  unreadCountForWorkspace(workspaceId: string): number {
    return this.items.reduce(
      (acc, n) => acc + (!n.read && n.workspaceId === workspaceId ? 1 : 0),
      0,
    );
  }

  unreadCountForSurface(workspaceId: string, surfaceId: string | null): number {
    return this.items.reduce(
      (acc, n) =>
        acc + (!n.read && n.workspaceId === workspaceId && n.surfaceId === surfaceId ? 1 : 0),
      0,
    );
  }

  /** Surface needs an attention ring while it has an unread notification. */
  surfaceNeedsAttention(surfaceId: string): boolean {
    return this.items.some((n) => !n.read && n.surfaceId === surfaceId);
  }

  attentionSurfaces(): string[] {
    const out = new Set<string>();
    for (const n of this.items) {
      if (!n.read && n.surfaceId !== null) out.add(n.surfaceId);
    }
    return [...out];
  }

  /** Total count (read + unread). */
  count(): number {
    return this.items.length;
  }

  getRevision(): number {
    return this.revision;
  }

  /** The serializable projection for the renderer. */
  view(): NotificationView {
    const unreadByWorkspace: Record<string, number> = {};
    const workspaceSummaries: Record<string, WorkspaceSummary> = {};
    // Newest-first: the first entry seen per workspace is its latest.
    for (const n of this.items) {
      if (!n.read) {
        unreadByWorkspace[n.workspaceId] = (unreadByWorkspace[n.workspaceId] ?? 0) + 1;
      }
      const summary = workspaceSummaries[n.workspaceId];
      if (summary === undefined) {
        workspaceSummaries[n.workspaceId] = {
          unread: 0,
          latest: { title: n.title, body: n.body, createdAt: n.createdAt },
        };
      }
    }
    for (const [wsId, summary] of Object.entries(workspaceSummaries)) {
      summary.unread = unreadByWorkspace[wsId] ?? 0;
    }
    return {
      notifications: this.list(),
      unreadTotal: this.unreadCount(),
      unreadByWorkspace,
      attentionSurfaces: this.attentionSurfaces(),
      workspaceSummaries,
    };
  }

  // ── subscription ────────────────────────────────────────────────────────

  /** Subscribe to any store mutation. Returns an unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private bump(): void {
    this.revision += 1;
    for (const l of this.listeners) l();
  }
}

function sameFocusMap(
  a: Record<string, string | undefined>,
  b: Record<string, string | undefined>,
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}
