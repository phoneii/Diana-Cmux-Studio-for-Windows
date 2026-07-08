import { describe, expect, it } from "vitest";
import { HandleRegistry, isUuid } from "../src/wire/handle-registry.js";
import {
  parseSocketRef,
  resolveSocketPassword,
  resolveSocketRefFromEnv,
} from "../src/transport/socket-ref.js";

describe("parseSocketRef", () => {
  it("detects unix paths", () => {
    expect(parseSocketRef("/tmp/cmux.sock")).toEqual({ kind: "unix", path: "/tmp/cmux.sock" });
  });

  it("detects win32 named pipes", () => {
    expect(parseSocketRef("\\\\.\\pipe\\cwinmux")).toEqual({
      kind: "pipe",
      path: "\\\\.\\pipe\\cwinmux",
    });
    expect(parseSocketRef("//./pipe/cwinmux")).toEqual({ kind: "pipe", path: "//./pipe/cwinmux" });
  });

  it("detects loopback TCP (upstream endpoint rules)", () => {
    expect(parseSocketRef("127.0.0.1:7777")).toEqual({ kind: "tcp", host: "127.0.0.1", port: 7777 });
    expect(parseSocketRef("localhost:7777")).toEqual({ kind: "tcp", host: "127.0.0.1", port: 7777 });
  });

  it("does not treat non-loopback host:port as TCP (falls back to unix path)", () => {
    expect(parseSocketRef("10.0.0.5:7777").kind).toBe("unix");
    expect(parseSocketRef("example.com:80").kind).toBe("unix");
  });

  it("rejects empty refs and invalid ports", () => {
    expect(() => parseSocketRef("  ")).toThrow(/empty/i);
    expect(() => parseSocketRef("127.0.0.1:0")).toThrow(/port/i);
    expect(() => parseSocketRef("127.0.0.1:70000")).toThrow(/port/i);
  });
});

describe("resolveSocketRefFromEnv", () => {
  it("prefers CMUX_SOCKET_PATH, then CMUX_SOCKET, then CWINMUX aliases", () => {
    expect(resolveSocketRefFromEnv({ CMUX_SOCKET_PATH: "/a" }).ref).toBe("/a");
    expect(resolveSocketRefFromEnv({ CMUX_SOCKET: "/b" }).ref).toBe("/b");
    expect(resolveSocketRefFromEnv({ CWINMUX_SOCKET_PATH: "/c" }).ref).toBe("/c");
    expect(
      resolveSocketRefFromEnv({ CMUX_SOCKET_PATH: "/a", CWINMUX_SOCKET_PATH: "/c" }).ref,
    ).toBe("/a");
  });

  it("fails on a CMUX_SOCKET_PATH / CMUX_SOCKET conflict (contract line 51)", () => {
    const resolution = resolveSocketRefFromEnv({ CMUX_SOCKET_PATH: "/a", CMUX_SOCKET: "/b" });
    expect(resolution.ref).toBeUndefined();
    expect(resolution.conflict).toContain("CMUX_SOCKET_PATH and CMUX_SOCKET differ");
  });

  it("accepts both set when equal", () => {
    expect(resolveSocketRefFromEnv({ CMUX_SOCKET_PATH: "/a", CMUX_SOCKET: "/a" }).ref).toBe("/a");
  });
});

describe("resolveSocketPassword", () => {
  it("prefers explicit, then CMUX, then CWINMUX", () => {
    expect(resolveSocketPassword({ CMUX_SOCKET_PASSWORD: "env" }, "flag")).toBe("flag");
    expect(resolveSocketPassword({ CMUX_SOCKET_PASSWORD: "env" })).toBe("env");
    expect(resolveSocketPassword({ CWINMUX_SOCKET_PASSWORD: "alias" })).toBe("alias");
    expect(resolveSocketPassword({})).toBeUndefined();
  });
});

describe("HandleRegistry", () => {
  it("mints stable kind:N refs and resolves both forms", () => {
    const registry = new HandleRegistry();
    const uuid = "9B6920C1-6C29-4C27-A069-78CF285F932A";
    expect(registry.ensureRef("workspace", uuid)).toBe("workspace:1");
    expect(registry.ensureRef("workspace", uuid)).toBe("workspace:1");
    expect(registry.ensureRef("workspace", "83F4E6A4-5246-4DB8-A412-9CE7B059FA6C")).toBe(
      "workspace:2",
    );
    expect(registry.ensureRef("surface", uuid)).toBe("surface:1");
    expect(registry.resolveHandle("workspace:1")).toBe(uuid);
    expect(registry.resolveHandle(uuid)).toBe(uuid);
    expect(registry.resolveHandle("workspace:99")).toBeUndefined();
    expect(registry.resolveHandle("   ")).toBeUndefined();
  });

  it("never reuses ordinals after removeRef", () => {
    const registry = new HandleRegistry();
    const first = "9B6920C1-6C29-4C27-A069-78CF285F932A";
    registry.ensureRef("workspace", first);
    registry.removeRef("workspace", first);
    expect(registry.resolveHandle("workspace:1")).toBeUndefined();
    expect(registry.ensureRef("workspace", "83F4E6A4-5246-4DB8-A412-9CE7B059FA6C")).toBe(
      "workspace:2",
    );
  });

  it("isUuid matches canonical UUIDs only", () => {
    expect(isUuid("9B6920C1-6C29-4C27-A069-78CF285F932A")).toBe(true);
    expect(isUuid("workspace:1")).toBe(false);
    expect(isUuid("1")).toBe(false);
  });
});
