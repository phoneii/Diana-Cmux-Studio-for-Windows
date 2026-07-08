import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "module";

// Probe PTY module loadability at collection time, mirroring the runtime
// fallback chain in loadPtyModule(): official node-pty first, then
// @lydell/node-pty (prebuilt linux binaries, no C++ toolchain needed). Only
// when NEITHER loads is the integration suite skipped (pure-logic unit suites
// still cover all the ported policy).
let nodePtyLoadable = false;
let loadError = "";
try {
  const require = createRequire(import.meta.url);
  try {
    require("node-pty");
  } catch {
    require("@lydell/node-pty");
  }
  nodePtyLoadable = true;
} catch (err) {
  loadError = err instanceof Error ? err.message : String(err);
}

const runOnPosix = process.platform !== "win32" && nodePtyLoadable;

describe.skipIf(!runOnPosix)("InProcessSessionHost (posix backend, live PTY)", () => {
  // Imported lazily so unit-only runs never touch node-pty's native module.
  let host: import("../src/in-process-session-host.js").InProcessSessionHost | undefined;

  afterEach(async () => {
    if (host) {
      await host.dispose();
      host = undefined;
    }
  });

  it("spawns bash -c echo, streams output, and reports exit", async () => {
    const { InProcessSessionHost } = await import("../src/in-process-session-host.js");

    let captured = "";
    const exit = new Promise<{ code: number; signal?: number }>((resolve) => {
      host = new InProcessSessionHost({
        onData: (_id, data) => {
          captured += data;
        },
        onExit: (_id, code, signal) => resolve({ code, signal }),
      });
    });

    const { pid } = await host!.spawn({
      surfaceId: "surf-it-1",
      shell: "posix",
      cols: 80,
      rows: 24,
      command: { file: "/bin/bash", args: ["-c", "echo cwinmux-ok"] },
    });

    expect(pid).toBeGreaterThan(0);
    expect(host!.has("surf-it-1")).toBe(true);
    expect(host!.pids().get("surf-it-1")).toBe(pid);

    const result = await exit;
    expect(result.code).toBe(0);
    expect(captured).toContain("cwinmux-ok");
    // onExit deletes the session from the host.
    expect(host!.has("surf-it-1")).toBe(false);
  }, 15000);

  it("reuses the live PTY for a duplicate surfaceId (StrictMode double-mount)", async () => {
    const { InProcessSessionHost } = await import("../src/in-process-session-host.js");
    host = new InProcessSessionHost({ onData: () => {}, onExit: () => {} });

    const first = await host.spawn({
      surfaceId: "surf-it-2",
      shell: "posix",
      cols: 80,
      rows: 24,
      command: { file: "/bin/bash", args: ["-i"] },
    });
    const second = await host.spawn({
      surfaceId: "surf-it-2",
      shell: "posix",
      cols: 80,
      rows: 24,
      command: { file: "/bin/bash", args: ["-i"] },
    });
    expect(second.pid).toBe(first.pid);
    expect(host.pids().size).toBe(1);

    await host.kill("surf-it-2");
    expect(host.has("surf-it-2")).toBe(false);
  }, 15000);

  it("write and resize do not throw on a live PTY", async () => {
    const { InProcessSessionHost } = await import("../src/in-process-session-host.js");
    host = new InProcessSessionHost({ onData: () => {}, onExit: () => {} });
    await host.spawn({
      surfaceId: "surf-it-3",
      shell: "posix",
      cols: 80,
      rows: 24,
      command: { file: "/bin/bash", args: ["-i"] },
    });
    expect(() => host!.write("surf-it-3", "echo hi\r")).not.toThrow();
    expect(() => host!.write("surf-it-3", "x".repeat(4096))).not.toThrow();
    expect(() => host!.resize("surf-it-3", 120, 40)).not.toThrow();
    // no-op resize is suppressed but still must not throw
    expect(() => host!.resize("surf-it-3", 120, 40)).not.toThrow();
    await new Promise((r) => setTimeout(r, 50));
  }, 15000);
});

// Always-present marker test so the file reports its skip reason clearly.
describe("posix integration availability", () => {
  it(nodePtyLoadable ? "node-pty native module loaded" : "node-pty native module NOT loadable — integration skipped", () => {
    if (!nodePtyLoadable) {
      // eslint-disable-next-line no-console
      console.warn(`[cmux-win/pty] node-pty not loadable: ${loadError}`);
    }
    expect(true).toBe(true);
  });
});
