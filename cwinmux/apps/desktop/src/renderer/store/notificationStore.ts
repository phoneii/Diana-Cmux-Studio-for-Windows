/**
 * Renderer-side notification store (M3a).
 *
 * The AUTHORITATIVE state machine lives in the main process
 * (@cwinmux/notifications, owned by NotificationService); this store is a
 * read-only mirror of the pushed NotificationView plus the panel's open/close
 * UI state. Mutations (mark read / dismiss / jump) are sent to main via
 * `window.cwinmux.notifyAction`, and the resulting view flows back through the
 * same `notif:state` push — one source of truth, no divergent optimistic copy
 * (cmux shared-behavior policy).
 *
 * Focus is pushed the other way: whenever the workspace store's active
 * workspace or any focused surface changes, we send main the focus picture so
 * it can suppress focused-surface deliveries and withdraw unread on focus.
 */
import { create } from "zustand";
import type {
  JumpTarget,
  NotifAction,
  NotificationView,
} from "../../shared/ipc";
import { useWorkspaceStore } from "./workspaceStore";
import { collectSurfaces } from "./tree";
import { getPane } from "../pane-registry";

const EMPTY_VIEW: NotificationView = {
  notifications: [],
  unreadTotal: 0,
  unreadByWorkspace: {},
  attentionSurfaces: [],
  workspaceSummaries: {},
};

export interface NotificationUiStore {
  view: NotificationView;
  panelOpen: boolean;
  setView: (view: NotificationView) => void;
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
}

export const useNotificationStore = create<NotificationUiStore>((set, get) => ({
  view: EMPTY_VIEW,
  panelOpen: false,
  setView: (view) => set({ view }),
  openPanel: () => set({ panelOpen: true }),
  closePanel: () => set({ panelOpen: false }),
  togglePanel: () => set({ panelOpen: !get().panelOpen }),
}));

/** Fire a notification mutation in main and mirror the fresh view back. */
export async function dispatchNotifAction(action: NotifAction): Promise<JumpTarget | null> {
  const result = await window.cwinmux.notifyAction(action);
  useNotificationStore.getState().setView(result.view);
  return result.jump ?? null;
}

/** Select a workspace + focus a surface for a jump/click navigation. */
export function navigateTo(target: JumpTarget | null): void {
  if (target === null) return;
  const store = useWorkspaceStore.getState();
  const ws = store.workspaces.find((w) => w.id === target.workspaceId);
  if (!ws) return;
  store.selectWorkspace(ws.id);
  if (target.surfaceId !== null && collectSurfaces(ws.tree).includes(target.surfaceId)) {
    store.focusSurface(ws.id, target.surfaceId);
    const sid = target.surfaceId;
    queueMicrotask(() => getPane(sid)?.focus());
  } else {
    queueMicrotask(() => getPane(ws.focusedSurfaceId)?.focus());
  }
}

/** Build the focus picture main needs (active workspace + focused surfaces). */
function focusPush(): { activeWorkspaceId: string | null; focusedSurfaceByWorkspace: Record<string, string> } {
  const s = useWorkspaceStore.getState();
  const focusedSurfaceByWorkspace: Record<string, string> = {};
  for (const ws of s.workspaces) focusedSurfaceByWorkspace[ws.id] = ws.focusedSurfaceId;
  return { activeWorkspaceId: s.activeWorkspaceId, focusedSurfaceByWorkspace };
}

/**
 * Install the notification bridge: pull the initial view, subscribe to pushes,
 * and forward the renderer's focus picture to main on every focus change.
 * Returns an unsubscribe (HMR hygiene).
 */
export function installNotifications(): () => void {
  const { setView } = useNotificationStore.getState();

  void window.cwinmux.getNotifications().then(setView).catch(() => {});
  const offPush = window.cwinmux.onNotifications((view) => setView(view));

  // Push focus now and whenever active-workspace / focused-surface changes.
  let last = "";
  const pushIfChanged = (): void => {
    const push = focusPush();
    const key = JSON.stringify(push);
    if (key === last) return;
    last = key;
    window.cwinmux.pushNotifFocus(push);
  };
  pushIfChanged();
  const offStore = useWorkspaceStore.subscribe(pushIfChanged);

  // The window's own focus/blur is owned by main, but re-push on visibility so
  // a late-arriving renderer resyncs the picture after a focus round-trip.
  const onVisibility = (): void => pushIfChanged();
  window.addEventListener("focus", onVisibility);
  window.addEventListener("blur", onVisibility);

  return () => {
    offPush();
    offStore();
    window.removeEventListener("focus", onVisibility);
    window.removeEventListener("blur", onVisibility);
  };
}
