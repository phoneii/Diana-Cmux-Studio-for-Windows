import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { RingBuffer } from "../src/ring-buffer.js";

const tmpDirs: string[] = [];
function scratch(): string {
  const d = mkdtempSync(path.join(tmpdir(), "cwinmux-ring-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("RingBuffer", () => {
  it("rejects a non-positive / non-integer ceiling", () => {
    expect(() => new RingBuffer(0)).toThrow();
    expect(() => new RingBuffer(-1)).toThrow();
    expect(() => new RingBuffer(1.5)).toThrow();
  });

  it("stores small writes without wrapping (grows from initial alloc)", () => {
    const rb = new RingBuffer(1024 * 1024);
    rb.write("hello ");
    rb.append("world");
    expect(rb.snapshot()).toBe("hello world");
    expect(rb.size).toBe(11);
    expect(rb.totalBytesWritten).toBe(11);
  });

  it("evicts oldest bytes once the ceiling is reached", () => {
    const rb = new RingBuffer(8); // tiny ceiling forces a classic fixed ring
    rb.write("abcdef"); // 6 bytes
    rb.write("ghij"); // 4 bytes -> total 10 > 8, oldest 2 evicted
    const out = rb.snapshot();
    expect(out.length).toBe(8);
    expect(out).toBe("cdefghij");
    expect(rb.size).toBe(8);
    // lifetime count keeps climbing past the ceiling
    expect(rb.totalBytesWritten).toBe(10);
  });

  it("keeps only the tail when a single write exceeds the ceiling", () => {
    const rb = new RingBuffer(4);
    rb.write("abcdefgh");
    expect(rb.snapshot()).toBe("efgh");
    expect(rb.size).toBe(4);
  });

  it("grows physical allocation on demand toward the ceiling", () => {
    const rb = new RingBuffer(1024 * 1024);
    expect(rb.allocatedBytes).toBe(64 * 1024); // initial
    rb.write(Buffer.alloc(200 * 1024, 0x61)); // 200KB of 'a'
    expect(rb.allocatedBytes).toBeGreaterThanOrEqual(200 * 1024);
    expect(rb.allocatedBytes).toBeLessThanOrEqual(rb.totalCapacity);
    expect(rb.size).toBe(200 * 1024);
  });

  it("preserves order across a wrap boundary", () => {
    const rb = new RingBuffer(5);
    rb.write("abcde"); // fills exactly
    rb.write("fg"); // wraps: drop a,b -> cdefg
    expect(rb.snapshot()).toBe("cdefg");
  });

  it("clear() empties the buffer but keeps the lifetime count", () => {
    const rb = new RingBuffer(16);
    rb.write("data");
    rb.clear();
    expect(rb.size).toBe(0);
    expect(rb.snapshot()).toBe("");
    expect(rb.totalBytesWritten).toBe(4);
  });

  it("round-trips through an atomic disk dump + load", async () => {
    const dir = scratch();
    const file = path.join(dir, "scroll.buf");
    const rb = new RingBuffer(1024);
    rb.write("scrollback line 1\nscrollback line 2\n");
    await rb.dumpToFile(file);

    const restored = RingBuffer.loadFromFile(file, 1024);
    expect(restored.snapshot()).toBe(rb.snapshot());
    // no tmp companions left behind after a successful dump
    expect(readdirSync(dir).some((n) => RingBuffer.isTmpFile(n))).toBe(false);
  });

  it("round-trips via fromSnapshot()", () => {
    const rb = new RingBuffer(1024);
    rb.write("abc\x1b[31mred\x1b[0m"); // ANSI preserved
    const text = rb.snapshot();
    const restored = RingBuffer.fromSnapshot(text, 1024);
    expect(restored.snapshot()).toBe(text);
  });

  it("loadFromFile on a missing file yields an empty ring", () => {
    const dir = scratch();
    const rb = RingBuffer.loadFromFile(path.join(dir, "nope.buf"), 512);
    expect(rb.size).toBe(0);
  });

  it("cleanupStaleTmpFiles removes orphaned tmp companions only", async () => {
    const dir = scratch();
    writeFileSync(path.join(dir, "scroll.buf.tmp.1234.5"), "partial");
    writeFileSync(path.join(dir, "scroll.buf"), "real");
    await RingBuffer.cleanupStaleTmpFiles(dir);
    const remaining = readdirSync(dir);
    expect(remaining).toContain("scroll.buf");
    expect(remaining.some((n) => RingBuffer.isTmpFile(n))).toBe(false);
  });
});
