/**
 * Feed store (M9) — a capped ring of agent-event FeedItems mirrored from main
 * (AgentService hooks + NotificationService). Newest-first for the panel. Main
 * owns the authoritative ring + broadcasts each item; this is a read-only mirror
 * plus the "jump to surface" / "respond (focus pane)" navigation.
 */
import { create } from "zustand";
import type { FeedItem } from "../../shared/ipc";
import { useWorkspaceStore } from "./workspaceStore";
import { collectSurfaces } from "./tree";
import { getPane } from "../pane-registry";

const RING_CAP = 500;

export interface FeedStore {
  items: FeedItem[];
  setAll: (items: FeedItem[]) => void;
  push: (item: FeedItem) => void;
}

export const useFeedStore = create<FeedStore>((set, get) => ({
  items: [],
  setAll: (items) => set({ items: items.slice(-RING_CAP) }),
  push: (item) => {
    const items = [...get().items, item];
    set({ items: items.length > RING_CAP ? items.slice(items.length - RING_CAP) : items });
  },
}));

/**
 * Jump to the surface a feed item came from: select its workspace + focus the
 * pane (cmux FeedJumpResolver → workspace.select + surface.focus). This is also
 * exactly what an approval "Respond" does — focus the pane so the user answers
 * in the agent's own TUI (no protocol-level approval injection here).
 */
export function jumpToFeedItem(item: FeedItem): void {
  const store = useWorkspaceStore.getState();
  const target = item.surfaceId;
  let ws = item.workspaceId
    ? store.workspaces.find((w) => w.id === item.workspaceId)
    : undefined;
  if (!ws && target) {
    ws = store.workspaces.find((w) => collectSurfaces(w.tree).includes(target));
  }
  if (!ws) return;
  store.selectWorkspace(ws.id);
  if (target && collectSurfaces(ws.tree).includes(target)) {
    store.focusSurface(ws.id, target);
    queueMicrotask(() => getPane(target)?.focus());
  } else {
    queueMicrotask(() => getPane(ws!.focusedSurfaceId)?.focus());
  }
}

/** Pull the initial ring + subscribe to pushes. Returns unsubscribe. */
export function installFeed(): () => void {
  void window.cwinmux
    .getFeed()
    .then((items) => useFeedStore.getState().setAll(items))
    .catch(() => {});
  return window.cwinmux.onFeed((item) => useFeedStore.getState().push(item));
}
