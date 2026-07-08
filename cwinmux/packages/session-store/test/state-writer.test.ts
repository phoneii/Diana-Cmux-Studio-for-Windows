import { describe, it, expect, afterEach, vi } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import {
  StateWriter,
  atomicWriteFileSync,
  isTmpFile,
} from "../src/state-writer.js";

const tmpDirs: string[] = [];
function scratch(): string {
  const d = mkdtempSync(path.join(tmpdir(), "cwinmux-sw-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  vi.useRealTimers();
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

function readEnvelope(file: string): { version: number; savedAt: number; payload: unknown } {
  return JSON.parse(readFileSync(file, "utf8"));
}

describe("StateWriter — atomicity", () => {
  it("writes via a tmp file and leaves no tmp companion on success", async () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<{ n: number }>(file, { version: 1 });
    await w.saveImmediate({ n: 42 });
    expect(readEnvelope(file).payload).toEqual({ n: 42 });
    expect(readdirSync(dir).some((f) => isTmpFile(f))).toBe(false);
  });

  it("a reader never observes partial data: a stray tmp does not corrupt load", async () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<{ n: number }>(file, { version: 1 });
    await w.saveImmediate({ n: 1 });
    // Simulate a crash that left a half-written tmp behind before the rename.
    writeFileSync(`${file}.tmp.9999.1`, "{ partial garbage");
    const loaded = w.load();
    expect(loaded?.payload).toEqual({ n: 1 }); // old data intact
  });

  it("a failed write leaves the previous file intact and drops no tmp", async () => {
    const dir = scratch();
    const good = path.join(dir, "state.json");
    const w = new StateWriter<{ n: number }>(good, { version: 1 });
    await w.saveImmediate({ n: 7 });

    // Force a write failure: target a path whose parent is a regular file.
    const blocker = path.join(dir, "blocker");
    writeFileSync(blocker, "x");
    expect(() => atomicWriteFileSync(path.join(blocker, "child.json"), "data")).toThrow();

    // Original data untouched, and no stray tmp left in the directory.
    expect(readEnvelope(good).payload).toEqual({ n: 7 });
    expect(readdirSync(dir).some((f) => isTmpFile(f))).toBe(false);
  });
});

describe("StateWriter — corruption tolerance", () => {
  it("invalid JSON → null + quarantined to a .corrupt sidecar", () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    writeFileSync(file, "}{ not json");
    const w = new StateWriter<{ n: number }>(file, { version: 1, clock: () => 123 });
    expect(w.load()).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(dir).some((f) => f.startsWith("state.json.corrupt-"))).toBe(true);
  });

  it("valid JSON but wrong envelope shape → null + quarantine", () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    writeFileSync(file, JSON.stringify({ nope: true }));
    const w = new StateWriter<{ n: number }>(file, { version: 1 });
    expect(w.load()).toBeNull();
    expect(readdirSync(dir).some((f) => f.startsWith("state.json.corrupt-"))).toBe(true);
  });

  it("failed validation → null + quarantine", () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    writeFileSync(file, JSON.stringify({ version: 1, savedAt: 1, payload: { bad: 1 } }));
    const w = new StateWriter<{ n: number }>(file, {
      version: 1,
      validate: (p): p is { n: number } =>
        typeof p === "object" && p !== null && typeof (p as { n?: unknown }).n === "number",
    });
    expect(w.load()).toBeNull();
  });

  it("missing / empty file → null (no quarantine)", () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<{ n: number }>(file, { version: 1 });
    expect(w.load()).toBeNull();
    writeFileSync(file, "   ");
    expect(w.load()).toBeNull();
    expect(readdirSync(dir).some((f) => f.startsWith("state.json.corrupt-"))).toBe(false);
  });
});

describe("StateWriter — migration", () => {
  it("runs the migrate hook when on-disk version is older", () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    writeFileSync(file, JSON.stringify({ version: 1, savedAt: 1, payload: { old: true } }));
    const w = new StateWriter<{ migrated: boolean }>(file, {
      version: 2,
      migrate: (payload, from) => {
        expect(from).toBe(1);
        expect(payload).toEqual({ old: true });
        return { migrated: true };
      },
    });
    const loaded = w.load();
    expect(loaded?.payload).toEqual({ migrated: true });
    expect(loaded?.version).toBe(2);
  });

  it("migrate returning null quarantines the file", () => {
    const dir = scratch();
    const file = path.join(dir, "state.json");
    writeFileSync(file, JSON.stringify({ version: 1, savedAt: 1, payload: {} }));
    const w = new StateWriter<{ n: number }>(file, { version: 2, migrate: () => null });
    expect(w.load()).toBeNull();
  });
});

describe("StateWriter — debounce / flush timing", () => {
  it("coalesces a burst to the latest snapshot after the trailing delay", async () => {
    vi.useFakeTimers();
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<string>(file, { version: 1, debounceMs: 1000, maxDelayMs: 5000 });

    w.save("a");
    w.save("b");
    w.save("c");
    expect(existsSync(file)).toBe(false); // nothing written yet

    await vi.advanceTimersByTimeAsync(999);
    expect(existsSync(file)).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await w.flush(); // let the in-flight async write land (real fs I/O)
    expect(readEnvelope(file).payload).toBe("c"); // latest wins
  });

  it("resets the trailing timer on each save", async () => {
    vi.useFakeTimers();
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<string>(file, { version: 1, debounceMs: 1000, maxDelayMs: 999999 });

    w.save("a");
    await vi.advanceTimersByTimeAsync(800);
    w.save("b"); // resets the 1000ms window
    await vi.advanceTimersByTimeAsync(800);
    expect(existsSync(file)).toBe(false); // 1600ms elapsed but each save reset it
    await vi.advanceTimersByTimeAsync(200);
    await w.flush();
    expect(readEnvelope(file).payload).toBe("b");
  });

  it("enforces the max-latency cap under a continuous stream of saves", async () => {
    vi.useFakeTimers();
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<string>(file, { version: 1, debounceMs: 1000, maxDelayMs: 2000 });

    w.save("a"); // firstPendingAt = 0, would fire at 1000
    await vi.advanceTimersByTimeAsync(900);
    w.save("b"); // resets; delay=min(1000, 2000-900)=1000 -> fires at 1900
    await vi.advanceTimersByTimeAsync(900); // t=1800, not yet
    expect(existsSync(file)).toBe(false);
    w.save("c"); // t=1800; delay=min(1000, 2000-1800)=200 -> capped to fire at 2000
    await vi.advanceTimersByTimeAsync(200); // t=2000
    await w.flush();
    expect(readEnvelope(file).payload).toBe("c");
  });

  it("flush() writes the pending snapshot immediately", async () => {
    vi.useFakeTimers();
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<string>(file, { version: 1, debounceMs: 1000 });
    w.save("pending");
    await w.flush();
    expect(readEnvelope(file).payload).toBe("pending");
  });

  it("flushSync() writes the pending snapshot synchronously", () => {
    vi.useFakeTimers();
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<string>(file, { version: 1, debounceMs: 1000 });
    w.save("exit-time");
    w.flushSync();
    expect(readEnvelope(file).payload).toBe("exit-time");
  });

  it("dispose() cancels the timer without writing", async () => {
    vi.useFakeTimers();
    const dir = scratch();
    const file = path.join(dir, "state.json");
    const w = new StateWriter<string>(file, { version: 1, debounceMs: 1000 });
    w.save("dropped");
    w.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(existsSync(file)).toBe(false);
  });

  it("runs onBeforeWrite before each disk write (async + sync paths)", async () => {
    vi.useFakeTimers();
    const dir = scratch();
    const file = path.join(dir, "state.json");
    let calls = 0;
    const w = new StateWriter<string>(file, {
      version: 1,
      debounceMs: 1000,
      onBeforeWrite: () => {
        calls++;
      },
    });
    w.save("a");
    await vi.advanceTimersByTimeAsync(1000);
    await w.flush(); // drain the async write so it can't race dir teardown
    expect(calls).toBe(1);
    w.save("b");
    w.flushSync();
    expect(calls).toBe(2);
  });
});
