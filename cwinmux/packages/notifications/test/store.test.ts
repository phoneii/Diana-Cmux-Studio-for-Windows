import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  NotificationStore,
  type FocusContext,
  type AddInput,
} from "../src/index.js";

/** A controllable clock + deterministic ids for exhaustive assertions. */
function makeStore(overrides?: {
  focus?: FocusContext;
  config?: { suppressOnlyFocusedSurface?: boolean; capacity?: number };
}) {
  let t = 1000;
  const clock = () => (t += 10);
  const store = new NotificationStore({
    clock,
    ...(overrides?.focus ? { focus: overrides.focus } : {}),
    ...(overrides?.config ? { config: overrides.config } : {}),
  });
  return { store, tick: () => (t += 10) };
}

function focus(
  windowFocused: boolean,
  activeWorkspaceId: string | null,
  focusedSurfaceByWorkspace: Record<string, string | undefined> = {},
): FocusContext {
  return { windowFocused, activeWorkspaceId, focusedSurfaceByWorkspace };
}

const osc9 = (partial: Partial<AddInput> & { workspaceId: string }): AddInput => ({
  source: "osc9",
  title: "Agent",
  body: "done",
  ...partial,
});

describe("add + ordering", () => {
  it("records a notification unread, newest-first", () => {
    const { store } = makeStore();
    const a = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1", body: "a" }));
    const b = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2", body: "b" }));
    const list = store.list();
    expect(list).toHaveLength(2);
    expect(list[0]!.id).toBe(b.notification.id); // newest first
    expect(list[1]!.id).toBe(a.notification.id);
    expect(list.every((n) => !n.read)).toBe(true);
    expect(store.unreadCount()).toBe(2);
  });

  it("uses the injected clock and id factory", () => {
    const store = new NotificationStore({ clock: () => 4242, idFactory: () => "fixed" });
    const { notification } = store.add(osc9({ workspaceId: "workspace:1" }));
    expect(notification.createdAt).toBe(4242);
    expect(notification.id).toBe("fixed");
  });

  it("defaults empty title/body and honors markUnread=false", () => {
    const { store } = makeStore();
    const { notification } = store.add({ workspaceId: "workspace:1", source: "socket", markUnread: false });
    expect(notification.title).toBe("");
    expect(notification.body).toBe("");
    expect(notification.read).toBe(true);
    expect(store.unreadCount()).toBe(0);
  });
});

describe("burst coalescing (per workspace+surface, last-write-wins)", () => {
  it("collapses a burst of 10 for one surface to a single latest entry", () => {
    const { store } = makeStore();
    let last = "";
    for (let i = 0; i < 10; i += 1) {
      last = `burst-${i}`;
      store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1", body: last }));
    }
    expect(store.count()).toBe(1);
    expect(store.list()[0]!.body).toBe("burst-9");
    expect(store.unreadCount()).toBe(1);
  });

  it("reports how many older entries it coalesced", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    const second = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    expect(second.coalesced).toBe(1);
  });

  it("keeps distinct surfaces separate", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" }));
    store.add(osc9({ workspaceId: "workspace:2", surfaceId: "surface:1" }));
    expect(store.count()).toBe(3);
  });

  it("treats a null surface as its own key (workspace-level)", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: null }));
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    expect(store.count()).toBe(2);
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: null }));
    expect(store.count()).toBe(2); // the null-surface entry coalesced
  });
});

describe("focused-surface suppression (shouldSuppressExternalDelivery)", () => {
  it("auto-reads and suppresses a notification for the focused surface while window focused", () => {
    const { store } = makeStore({
      focus: focus(true, "workspace:1", { "workspace:1": "surface:1" }),
    });
    const out = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    expect(out.suppressed).toBe(true);
    expect(out.shouldToast).toBe(false);
    expect(out.notification.read).toBe(true);
    expect(store.unreadCount()).toBe(0);
    expect(store.attentionSurfaces()).toEqual([]);
  });

  it("does NOT suppress a non-focused surface in the active workspace", () => {
    const { store } = makeStore({
      focus: focus(true, "workspace:1", { "workspace:1": "surface:1" }),
    });
    const out = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" }));
    expect(out.suppressed).toBe(false);
    expect(store.unreadCount()).toBe(1);
    expect(store.attentionSurfaces()).toEqual(["surface:2"]);
    // window focused => no OS toast even though it's in-app unread
    expect(out.shouldToast).toBe(false);
  });

  it("does NOT suppress a background workspace's surface", () => {
    const { store } = makeStore({
      focus: focus(true, "workspace:1", { "workspace:1": "surface:1" }),
    });
    const out = store.add(osc9({ workspaceId: "workspace:2", surfaceId: "surface:9" }));
    expect(out.suppressed).toBe(false);
    expect(store.unreadCountForWorkspace("workspace:2")).toBe(1);
  });

  it("toasts when the window is unfocused", () => {
    const { store } = makeStore({
      focus: focus(false, "workspace:1", { "workspace:1": "surface:1" }),
    });
    const out = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    expect(out.suppressed).toBe(false); // window blurred => never suppressed
    expect(out.shouldToast).toBe(true);
    expect(store.unreadCount()).toBe(1);
  });

  it("treats a null-surface notification for the active workspace as focused", () => {
    const { store } = makeStore({ focus: focus(true, "workspace:1", { "workspace:1": "surface:1" }) });
    const out = store.add(osc9({ workspaceId: "workspace:1", surfaceId: null }));
    expect(out.suppressed).toBe(true);
  });
});

describe("auto-withdraw on focus change", () => {
  it("legacy (default): focusing the workspace clears every unread in it", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" }));
    expect(store.unreadCountForWorkspace("workspace:1")).toBe(2);
    store.setFocus(focus(true, "workspace:1", { "workspace:1": "surface:2" }));
    expect(store.unreadCountForWorkspace("workspace:1")).toBe(0);
    expect(store.attentionSurfaces()).toEqual([]);
  });

  it("suppressOnlyFocusedSurface: focusing clears only the exact surface", () => {
    const { store } = makeStore({ config: { suppressOnlyFocusedSurface: true } });
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" }));
    store.setFocus(focus(true, "workspace:1", { "workspace:1": "surface:2" }));
    expect(store.surfaceNeedsAttention("surface:2")).toBe(false);
    expect(store.surfaceNeedsAttention("surface:1")).toBe(true); // stays until focused
    expect(store.unreadCountForWorkspace("workspace:1")).toBe(1);
  });

  it("does not withdraw while the window is blurred", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" }));
    store.setFocus(focus(false, "workspace:1", { "workspace:1": "surface:1" }));
    expect(store.unreadCount()).toBe(1);
  });

  it("does not touch a background workspace's unread on focus", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:2", surfaceId: "surface:9" }));
    store.setFocus(focus(true, "workspace:1", { "workspace:1": "surface:1" }));
    expect(store.unreadCountForWorkspace("workspace:2")).toBe(1);
  });
});

describe("read lifecycle", () => {
  let store: NotificationStore;
  let ids: string[];
  beforeEach(() => {
    store = makeStore().store;
    ids = [
      store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" })).notification.id,
      store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" })).notification.id,
      store.add(osc9({ workspaceId: "workspace:2", surfaceId: "surface:3" })).notification.id,
    ];
  });

  it("markRead one and markUnread back", () => {
    expect(store.markRead(ids[0]!)).toBe(true);
    expect(store.markRead(ids[0]!)).toBe(false); // already read
    expect(store.unreadCount()).toBe(2);
    expect(store.markUnread(ids[0]!)).toBe(true);
    expect(store.unreadCount()).toBe(3);
  });

  it("markAllRead", () => {
    store.markAllRead();
    expect(store.unreadCount()).toBe(0);
  });

  it("markReadForWorkspace", () => {
    store.markReadForWorkspace("workspace:1");
    expect(store.unreadCountForWorkspace("workspace:1")).toBe(0);
    expect(store.unreadCountForWorkspace("workspace:2")).toBe(1);
  });

  it("markReadForSurface", () => {
    store.markReadForSurface("workspace:1", "surface:1");
    expect(store.surfaceNeedsAttention("surface:1")).toBe(false);
    expect(store.surfaceNeedsAttention("surface:2")).toBe(true);
  });

  it("dismiss removes an entry entirely", () => {
    expect(store.dismiss(ids[0]!)).toBe(true);
    expect(store.dismiss(ids[0]!)).toBe(false);
    expect(store.count()).toBe(2);
  });

  it("clear empties the store", () => {
    store.clear();
    expect(store.count()).toBe(0);
  });
});

describe("navigation", () => {
  it("jumpToLatestUnread returns the most recent unread; oldest returns the last", () => {
    const { store } = makeStore();
    const a = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1", body: "a" }));
    const b = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2", body: "b" }));
    const c = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:3", body: "c" }));
    expect(store.jumpToLatestUnread()!.id).toBe(c.notification.id);
    expect(store.jumpToOldestUnread()!.id).toBe(a.notification.id);
    store.markRead(c.notification.id);
    expect(store.jumpToLatestUnread()!.id).toBe(b.notification.id);
  });

  it("jump returns null when nothing is unread", () => {
    const { store } = makeStore();
    store.add({ workspaceId: "workspace:1", source: "socket", markUnread: false });
    expect(store.jumpToLatestUnread()).toBeNull();
    expect(store.jumpToOldestUnread()).toBeNull();
  });

  it("markLatestAsOldestUnread moves newest to oldest-unread and returns next latest", () => {
    const { store } = makeStore();
    const a = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1", body: "a" }));
    const b = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2", body: "b" }));
    const c = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:3", body: "c" }));
    // list newest-first: c, b, a  (all unread)
    const target = store.markLatestAsOldestUnread();
    // c moves to oldest unread; latest unread is now b
    expect(target).toEqual({ workspaceId: "workspace:1", surfaceId: "surface:2" });
    const list = store.list();
    expect(list[list.length - 1]!.id).toBe(c.notification.id);
    expect(list[0]!.id).toBe(b.notification.id);
    expect(store.jumpToOldestUnread()!.id).toBe(c.notification.id);
    // untouched entries stay unread
    expect(store.unreadCount()).toBe(3);
    void a;
  });

  it("markLatestAsOldestUnread returns null on an empty store", () => {
    const { store } = makeStore();
    expect(store.markLatestAsOldestUnread()).toBeNull();
  });
});

describe("view projection", () => {
  it("summarizes unread counts + latest text per workspace", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1", title: "T1", body: "old" }));
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2", title: "T2", body: "new" }));
    store.add(osc9({ workspaceId: "workspace:2", surfaceId: "surface:3", title: "T3", body: "solo" }));
    const view = store.view();
    expect(view.unreadTotal).toBe(3);
    expect(view.unreadByWorkspace).toEqual({ "workspace:1": 2, "workspace:2": 1 });
    expect(view.workspaceSummaries["workspace:1"]!.latest!.body).toBe("new");
    expect(view.workspaceSummaries["workspace:1"]!.unread).toBe(2);
    expect(view.attentionSurfaces.sort()).toEqual(["surface:1", "surface:2", "surface:3"]);
  });

  it("keeps the latest text even after everything is read (badge zero)", () => {
    const { store } = makeStore();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1", body: "hello" }));
    store.markAllRead();
    const view = store.view();
    expect(view.workspaceSummaries["workspace:1"]!.latest!.body).toBe("hello");
    expect(view.workspaceSummaries["workspace:1"]!.unread).toBe(0);
    expect(view.attentionSurfaces).toEqual([]);
  });
});

describe("capacity eviction (read-preferring)", () => {
  it("drops the oldest READ entry first over capacity", () => {
    const { store } = makeStore({ config: { capacity: 3 } });
    // 3 distinct surfaces so nothing coalesces
    const a = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" })).notification.id;
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" }));
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:3" }));
    store.markRead(a); // oldest is read
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:4" }));
    expect(store.count()).toBe(3);
    expect(store.get(a)).toBeNull(); // the read entry was evicted
  });

  it("drops the oldest entry when all are unread", () => {
    const { store } = makeStore({ config: { capacity: 2 } });
    const a = store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:1" })).notification.id;
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" }));
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:3" }));
    expect(store.count()).toBe(2);
    expect(store.get(a)).toBeNull();
  });
});

describe("subscription", () => {
  it("notifies subscribers on mutation and bumps revision", () => {
    const { store } = makeStore();
    const cb = vi.fn();
    const off = store.subscribe(cb);
    const r0 = store.getRevision();
    store.add(osc9({ workspaceId: "workspace:1" }));
    expect(cb).toHaveBeenCalledTimes(1);
    expect(store.getRevision()).toBe(r0 + 1);
    off();
    store.add(osc9({ workspaceId: "workspace:1", surfaceId: "surface:2" }));
    expect(cb).toHaveBeenCalledTimes(1); // unsubscribed
  });
});
