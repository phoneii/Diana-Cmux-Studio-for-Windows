import { describe, it, expect } from "vitest";
import {
  CHUNK_SIZE,
  CHUNK_THRESHOLD,
  SerialWriter,
  splitIntoChunks,
} from "../src/lib/chunker.js";

const flush = () => new Promise<void>((r) => setImmediate(r));

async function drainSetImmediate(writer: SerialWriter): Promise<void> {
  // The chunked path yields with setImmediate between chunks; keep flushing
  // until the promise chain settles.
  await writer.drain();
}

describe("splitIntoChunks", () => {
  it("returns [] for empty input", () => {
    expect(splitIntoChunks("", 10)).toEqual([]);
  });

  it("keeps a short string as a single chunk", () => {
    expect(splitIntoChunks("hello", 10)).toEqual(["hello"]);
  });

  it("splits at the chunk boundary", () => {
    expect(splitIntoChunks("abcdef", 2)).toEqual(["ab", "cd", "ef"]);
  });

  it("last chunk holds the remainder", () => {
    expect(splitIntoChunks("abcde", 2)).toEqual(["ab", "cd", "e"]);
  });

  it("defaults to CHUNK_SIZE and produces <=1KB chunks", () => {
    const data = "x".repeat(8 * 1024);
    const chunks = splitIntoChunks(data);
    expect(chunks.length).toBe(8);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(CHUNK_SIZE);
    expect(chunks.join("")).toBe(data);
  });

  it("throws on non-positive size", () => {
    expect(() => splitIntoChunks("x", 0)).toThrow();
    expect(() => splitIntoChunks("x", -1)).toThrow();
  });

  it("exposes the ConPTY constants", () => {
    expect(CHUNK_SIZE).toBe(1024);
    expect(CHUNK_THRESHOLD).toBe(1024);
  });
});

describe("SerialWriter", () => {
  it("ignores empty writes", () => {
    const writes: string[] = [];
    const w = new SerialWriter((d) => writes.push(d), () => true);
    w.enqueue("");
    expect(writes).toEqual([]);
    expect(w.pending).toBe(0);
  });

  it("fast-paths a small write synchronously (single write, no queue)", () => {
    const writes: string[] = [];
    const w = new SerialWriter((d) => writes.push(d), () => true);
    w.enqueue("echo hi\r");
    expect(writes).toEqual(["echo hi\r"]);
    expect(w.pending).toBe(0);
  });

  it("fast-paths a write exactly at the threshold", () => {
    const writes: string[] = [];
    const w = new SerialWriter((d) => writes.push(d), () => true);
    const atThreshold = "y".repeat(CHUNK_THRESHOLD);
    w.enqueue(atThreshold);
    expect(writes).toEqual([atThreshold]);
  });

  it("chunks a large paste into <=CHUNK_SIZE writes, preserving byte order", async () => {
    const writes: string[] = [];
    const w = new SerialWriter((d) => writes.push(d), () => true);
    const big = "abcdefghij".repeat(300); // 3000 chars > threshold
    w.enqueue(big);
    expect(w.pending).toBe(1);
    await drainSetImmediate(w);
    expect(writes.length).toBe(Math.ceil(big.length / CHUNK_SIZE));
    for (const c of writes) expect(c.length).toBeLessThanOrEqual(CHUNK_SIZE);
    expect(writes.join("")).toBe(big);
    expect(w.pending).toBe(0);
  });

  it("serializes two large pastes so their bytes never interleave", async () => {
    const writes: string[] = [];
    const w = new SerialWriter((d) => writes.push(d), () => true);
    const a = "A".repeat(2048);
    const b = "B".repeat(2048);
    w.enqueue(a);
    w.enqueue(b);
    await drainSetImmediate(w);
    const joined = writes.join("");
    expect(joined).toBe(a + b);
    // No chunk mixes A and B.
    for (const c of writes) {
      expect(/^A+$/.test(c) || /^B+$/.test(c)).toBe(true);
    }
  });

  it("routes a small write through the queue while a paste is pending (no reorder)", async () => {
    const writes: string[] = [];
    const w = new SerialWriter((d) => writes.push(d), () => true);
    const big = "Z".repeat(3000);
    w.enqueue(big); // starts slow path, pending=1
    w.enqueue("k"); // small, but pending>0 -> must queue behind the paste
    await drainSetImmediate(w);
    expect(writes.join("")).toBe(big + "k");
    expect(writes[writes.length - 1]).toBe("k");
  });

  it("abandons remaining chunks once the PTY is no longer alive", async () => {
    const writes: string[] = [];
    let alive = true;
    const w = new SerialWriter((d) => writes.push(d), () => alive);
    const big = "q".repeat(5000);
    w.enqueue(big);
    // Kill after the first chunk drains.
    await flush();
    alive = false;
    await drainSetImmediate(w);
    // At least one but fewer than the full set of chunks were written.
    expect(writes.length).toBeGreaterThanOrEqual(1);
    expect(writes.join("").length).toBeLessThan(big.length);
  });

  it("respects custom chunkSize/threshold options", async () => {
    const writes: string[] = [];
    const w = new SerialWriter((d) => writes.push(d), () => true, {
      chunkSize: 4,
      threshold: 4,
    });
    w.enqueue("abcd"); // == threshold -> fast path
    expect(writes).toEqual(["abcd"]);
    w.enqueue("abcdefgh"); // > threshold -> chunked into 4s
    await drainSetImmediate(w);
    expect(writes.slice(1)).toEqual(["abcd", "efgh"]);
  });
});
