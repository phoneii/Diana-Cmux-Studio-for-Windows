import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { SessionStore, scrollbackFileBase } from "../src/session-store.js";
import type { SessionSnapshot } from "../src/session-schema.js";

const tmpDirs: string[] = [];
function scratch(): string {
  const d = mkdtempSync(path.join(tmpdir(), "cwinmux-ss-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

function snap(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    workspaces: [
      {
        id: "workspace:1",
        customTitle: null,
        focusedSurfaceId: "surface:1",
        tree: {
          type: "split",
          id: "node:1",
          orientation: "vertical",
          ratio: 0.6,
          first: { type: "leaf", id: "node:1:leaf", surfaceId: "surface:1" },
          second: { type: "leaf", id: "node:2", surfaceId: "surface:2" },
        },
      },
      {
        id: "workspace:2",
        customTitle: "Agent",
        focusedSurfaceId: "surface:3",
        tree: { type: "leaf", id: "node:3", surfaceId: "surface:3" },
      },
    ],
    activeWorkspaceId: "workspace:2",
    surfaces: {
      "surface:1": { id: "surface:1", shell: "pwsh", cwd: "C:\\dev", title: "pwsh", scrollback: "one" },
      "surface:2": {
        id: "surface:2",
        shell: "wsl",
        distro: "Ubuntu",
        cwd: "/home/me",
        title: "bash",
        scrollback: "two",
      },
      "surface:3": { id: "surface:3", shell: "cmd", cwd: null, title: null, scrollback: "three" },
    },
    sidebarCollapsed: true,
    sidebarWidth: 320,
    wsSeq: 3,
    surfaceSeq: 4,
    nodeSeq: 4,
    appVersion: "0.1.0",
    platform: "win32",
    ...overrides,
  };
}

describe("SessionStore — round trip", () => {
  it("saves and restores a multi-workspace snapshot with scrollback", async () => {
    const dir = scratch();
    const store = new SessionStore(dir);
    const big = "x".repeat(300 * 1024); // ~300 KB scrollback
    const s = snap();
    s.surfaces["surface:1"]!.scrollback = big;

    store.saveSnapshot(s);
    await store.flush();

    // scrollback lives in sidecars, not in session.json
    const sessionJson = readFileSync(path.join(dir, "session.json"), "utf8");
    expect(sessionJson).not.toContain(big);
    expect(sessionJson.length).toBeLessThan(10 * 1024);
    expect(existsSync(path.join(dir, "scrollback", "surface-1.txt"))).toBe(true);

    const restored = new SessionStore(dir).loadLatest();
    expect(restored).not.toBeNull();
    const r = restored!.snapshot;
    expect(r.activeWorkspaceId).toBe("workspace:2");
    expect(r.workspaces).toHaveLength(2);
    expect(r.workspaces[0]!.tree).toEqual(s.workspaces[0]!.tree);
    expect(r.sidebarWidth).toBe(320);
    expect(r.sidebarCollapsed).toBe(true);
    expect(r.wsSeq).toBe(3);
    expect(r.surfaces["surface:1"]!.scrollback).toBe(big);
    expect(r.surfaces["surface:2"]!.scrollback).toBe("two");
    expect(r.surfaces["surface:2"]!.distro).toBe("Ubuntu");
    expect(r.surfaces["surface:3"]!.scrollback).toBe("three");
  });

  it("returns null when there is no saved session", () => {
    const dir = scratch();
    expect(new SessionStore(dir).loadLatest()).toBeNull();
  });
});

describe("SessionStore — scrollback change detection", () => {
  it("rewrites a scrollback sidecar only when its content changes", async () => {
    const dir = scratch();
    const store = new SessionStore(dir);
    const s = snap();

    store.saveSnapshot(s);
    await store.flush();
    const file = path.join(dir, "scrollback", scrollbackFileBase("surface:1") + ".txt");
    expect(existsSync(file)).toBe(true);

    // Delete the sidecar, then save the SAME content again: unchanged hash ->
    // the store must NOT rewrite it, so the file stays absent.
    rmSync(file);
    store.saveSnapshot(snap());
    await store.flush();
    expect(existsSync(file)).toBe(false);

    // Now change the content: it must be written again.
    const changed = snap();
    changed.surfaces["surface:1"]!.scrollback = "DIFFERENT";
    store.saveSnapshot(changed);
    await store.flush();
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("DIFFERENT");
  });
});

describe("SessionStore — prune", () => {
  it("drops scrollback sidecars for surfaces no longer in the snapshot", async () => {
    const dir = scratch();
    const store = new SessionStore(dir);
    store.saveSnapshot(snap());
    await store.flush();

    const sbDir = path.join(dir, "scrollback");
    expect(readdirSync(sbDir).sort()).toEqual(["surface-1.txt", "surface-2.txt", "surface-3.txt"]);

    // Save a snapshot that only keeps surface:1.
    const trimmed = snap({
      workspaces: [
        {
          id: "workspace:1",
          customTitle: null,
          focusedSurfaceId: "surface:1",
          tree: { type: "leaf", id: "node:1", surfaceId: "surface:1" },
        },
      ],
      activeWorkspaceId: "workspace:1",
      surfaces: {
        "surface:1": { id: "surface:1", shell: "pwsh", cwd: "C:\\dev", title: "pwsh", scrollback: "one" },
      },
    });
    store.saveSnapshot(trimmed);
    await store.flush();
    expect(readdirSync(sbDir)).toEqual(["surface-1.txt"]);
  });
});

describe("SessionStore — lock lifecycle / crash marker", () => {
  it("beginSession creates the lock; markCleanShutdown removes it", () => {
    const dir = scratch();
    const store = new SessionStore(dir);
    store.beginSession();
    expect(existsSync(path.join(dir, "session.lock"))).toBe(true);
    store.saveSnapshot(snap());
    store.markCleanShutdown();
    expect(existsSync(path.join(dir, "session.lock"))).toBe(false);
  });

  it("reports unclean=true when a previous run left the lock behind", async () => {
    const dir = scratch();
    const run1 = new SessionStore(dir);
    run1.beginSession();
    run1.saveSnapshot(snap());
    await run1.flush();
    // Simulate a crash: no markCleanShutdown, lock stays.

    const run2 = new SessionStore(dir);
    const loaded = run2.loadLatest();
    expect(loaded).not.toBeNull();
    expect(loaded!.unclean).toBe(true);
    expect(run2.unclean).toBe(true);
  });

  it("reports unclean=false after a clean shutdown", async () => {
    const dir = scratch();
    const run1 = new SessionStore(dir);
    run1.beginSession();
    run1.saveSnapshot(snap());
    run1.markCleanShutdown();

    const run2 = new SessionStore(dir);
    const loaded = run2.loadLatest();
    expect(loaded).not.toBeNull();
    expect(loaded!.unclean).toBe(false);
  });
});

describe("SessionStore — flushSync (process exit)", () => {
  it("persists pending state and scrollbacks synchronously", () => {
    const dir = scratch();
    const store = new SessionStore(dir);
    store.beginSession();
    store.saveSnapshot(snap());
    store.flushSync();
    expect(existsSync(path.join(dir, "session.json"))).toBe(true);
    expect(existsSync(path.join(dir, "scrollback", "surface-1.txt"))).toBe(true);

    const restored = new SessionStore(dir).loadLatest();
    expect(restored!.snapshot.surfaces["surface:1"]!.scrollback).toBe("one");
  });
});
