import { describe, it, expect } from "vitest";
import { validateSession, type SessionSnapshot } from "../src/session-schema.js";

function makeValid(): SessionSnapshot {
  return {
    workspaces: [
      {
        id: "workspace:1",
        customTitle: null,
        focusedSurfaceId: "surface:1",
        tree: {
          type: "split",
          id: "node:1",
          orientation: "horizontal",
          ratio: 0.5,
          first: { type: "leaf", id: "node:1:leaf", surfaceId: "surface:1" },
          second: { type: "leaf", id: "node:2", surfaceId: "surface:2" },
        },
      },
      {
        id: "workspace:2",
        customTitle: "My Agent",
        focusedSurfaceId: "surface:3",
        tree: { type: "leaf", id: "node:3", surfaceId: "surface:3" },
      },
    ],
    activeWorkspaceId: "workspace:1",
    surfaces: {
      "surface:1": { id: "surface:1", shell: "pwsh", cwd: "C:\\Users\\me", title: "pwsh" },
      "surface:2": {
        id: "surface:2",
        shell: "wsl",
        distro: "Ubuntu",
        cwd: "/home/me",
        title: null,
        scrollback: "hello",
        scrollbackHash: "abc",
      },
      "surface:3": { id: "surface:3", shell: "cmd", cwd: null, title: "cmd" },
    },
    sidebarCollapsed: false,
    sidebarWidth: 240,
    wsSeq: 3,
    surfaceSeq: 4,
    nodeSeq: 4,
    appVersion: "0.1.0",
    platform: "win32",
  };
}

describe("validateSession", () => {
  it("accepts a valid multi-workspace snapshot", () => {
    expect(validateSession(makeValid())).toBe(true);
  });

  it("accepts a snapshot round-tripped through JSON", () => {
    const parsed = JSON.parse(JSON.stringify(makeValid()));
    expect(validateSession(parsed)).toBe(true);
  });

  it.each([
    ["null", null],
    ["a string", "nope"],
    ["a number", 5],
    ["an array", []],
    ["empty object", {}],
  ])("rejects garbage: %s", (_label, value) => {
    expect(validateSession(value)).toBe(false);
  });

  it("rejects when workspaces is not an array", () => {
    const s = makeValid() as unknown as Record<string, unknown>;
    s["workspaces"] = "no";
    expect(validateSession(s)).toBe(false);
  });

  it("rejects a malformed split tree (missing child)", () => {
    const s = makeValid();
    (s.workspaces[0]!.tree as Record<string, unknown>)["second"] = { type: "leaf", id: "x" };
    expect(validateSession(s)).toBe(false);
  });

  it("rejects an invalid split orientation", () => {
    const s = makeValid();
    (s.workspaces[0]!.tree as Record<string, unknown>)["orientation"] = "diagonal";
    expect(validateSession(s)).toBe(false);
  });

  it("rejects a surface with a non-string shell", () => {
    const s = makeValid();
    (s.surfaces["surface:1"] as unknown as Record<string, unknown>)["shell"] = 5;
    expect(validateSession(s)).toBe(false);
  });

  it("rejects a non-boolean sidebarCollapsed", () => {
    const s = makeValid() as unknown as Record<string, unknown>;
    s["sidebarCollapsed"] = "false";
    expect(validateSession(s)).toBe(false);
  });

  it("rejects a non-integer sequence counter", () => {
    const s = makeValid();
    s.wsSeq = 1.5;
    expect(validateSession(s)).toBe(false);
  });

  it("rejects when activeWorkspaceId does not name an existing workspace", () => {
    const s = makeValid();
    s.activeWorkspaceId = "workspace:999";
    expect(validateSession(s)).toBe(false);
  });

  it("rejects missing appVersion / platform", () => {
    const s = makeValid() as unknown as Record<string, unknown>;
    delete s["platform"];
    expect(validateSession(s)).toBe(false);
  });

  it("tolerates unknown extra keys (forward compatibility)", () => {
    const s = makeValid() as unknown as Record<string, unknown>;
    s["futureField"] = { anything: true };
    expect(validateSession(s)).toBe(true);
  });
});
