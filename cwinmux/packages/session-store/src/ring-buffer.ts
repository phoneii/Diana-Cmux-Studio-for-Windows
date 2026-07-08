/**
 * RingBuffer — fixed-ceiling circular byte buffer for terminal scrollback.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux), MIT
 * License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md and the
 * repo-level THIRD_PARTY_NOTICES.md.
 *
 * Faithful port of wmux `src/daemon/RingBuffer.ts`: a byte-bounded ring that
 * grows its physical allocation on demand (from 64 KB, doubling toward the
 * ceiling) so idle sessions stay small, and once at the ceiling wraps and
 * evicts the oldest bytes. Preserves raw bytes (ANSI escapes included) without
 * filtering. Disk snapshot/restore uses the atomic writers from
 * ./state-writer (tmp + fsync + rename), so a reader never observes a partial
 * scrollback dump.
 *
 * v1 session restore captures scrollback from xterm's serialize() addon at
 * save time; this ring is the continuous-capture path a future detached daemon
 * (PLAN.md M10) will feed live. It is implemented per the reference regardless.
 */

import { readFileSync } from "node:fs";
import { readdir, unlink } from "node:fs/promises";
import * as path from "node:path";
import {
  atomicWriteFile,
  atomicWriteFileSync,
  isTmpFile,
} from "./state-writer.js";

/** Initial physical allocation for a new buffer (grows toward the ceiling). */
const INITIAL_PHYSICAL_BYTES = 64 * 1024;

export class RingBuffer {
  private buffer: Buffer;
  private readonly capacity: number; // logical ceiling
  private physical: number; // bytes currently allocated (<= capacity)
  private writePos: number; // next write position (0..physical-1)
  private length: number; // bytes currently stored (<= physical)
  private totalWritten: number; // monotonic lifetime byte count

  constructor(capacityBytes: number) {
    if (capacityBytes <= 0 || !Number.isInteger(capacityBytes)) {
      throw new Error("capacityBytes must be a positive integer");
    }
    this.capacity = capacityBytes;
    this.physical = Math.min(INITIAL_PHYSICAL_BYTES, capacityBytes);
    this.buffer = Buffer.alloc(this.physical);
    this.writePos = 0;
    this.length = 0;
    this.totalWritten = 0;
  }

  /**
   * Grow the physical allocation so it can hold at least `needed` bytes,
   * doubling each step and clamping at the ceiling. Existing contents are
   * copied in logical order (oldest→newest), which also un-wraps the ring.
   */
  private ensureCapacity(needed: number): void {
    if (this.physical >= this.capacity || needed <= this.physical) return;
    let next = this.physical;
    while (next < needed && next < this.capacity) next *= 2;
    next = Math.min(next, this.capacity);
    if (next === this.physical) return;

    const existing = this.readAll();
    const grown = Buffer.alloc(next);
    existing.copy(grown, 0);
    this.buffer = grown;
    this.physical = next;
    this.writePos = existing.length; // length < next, so no wrap
    this.length = existing.length;
  }

  /**
   * Append a chunk. Strings are encoded UTF-8. If the chunk exceeds capacity,
   * only the last `capacity` bytes are preserved.
   */
  write(data: Buffer | string): void {
    const chunk = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const dataLen = chunk.length;
    if (dataLen === 0) return;

    this.totalWritten += dataLen;
    this.ensureCapacity(this.length + dataLen);

    // Incoming data larger than the current allocation: keep only the tail.
    if (dataLen >= this.physical) {
      const offset = dataLen - this.physical;
      chunk.copy(this.buffer, 0, offset, dataLen);
      this.writePos = 0;
      this.length = this.physical;
      return;
    }

    const spaceToEnd = this.physical - this.writePos;
    if (dataLen <= spaceToEnd) {
      chunk.copy(this.buffer, this.writePos);
    } else {
      chunk.copy(this.buffer, this.writePos, 0, spaceToEnd);
      chunk.copy(this.buffer, 0, spaceToEnd, dataLen);
    }

    this.writePos = (this.writePos + dataLen) % this.physical;
    this.length = Math.min(this.length + dataLen, this.physical);
  }

  /** Alias for {@link write} — reads more naturally for continuous capture. */
  append(data: Buffer | string): void {
    this.write(data);
  }

  /** All stored data in order (oldest→newest). Returns a fresh copy. */
  readAll(): Buffer {
    if (this.length === 0) return Buffer.alloc(0);
    if (this.length < this.physical) {
      return Buffer.from(this.buffer.subarray(0, this.length));
    }
    // Wrapped: [writePos..physical) + [0..writePos)
    const tail = this.buffer.subarray(this.writePos, this.physical);
    const head = this.buffer.subarray(0, this.writePos);
    return Buffer.concat([tail, head]);
  }

  /** Stored data decoded as a UTF-8 string (scrollback snapshot). */
  snapshot(): string {
    return this.readAll().toString("utf8");
  }

  /** Reset all pointers and zero the backing store. */
  clear(): void {
    this.buffer.fill(0);
    this.writePos = 0;
    this.length = 0;
    // totalWritten is intentionally NOT reset (monotonic lifetime count).
  }

  /** Bytes currently stored. */
  get size(): number {
    return this.length;
  }

  /** Logical ceiling in bytes. */
  get totalCapacity(): number {
    return this.capacity;
  }

  /** Bytes currently committed for backing storage. */
  get allocatedBytes(): number {
    return this.physical;
  }

  /** Total bytes ever written over this buffer's lifetime (monotonic). */
  get totalBytesWritten(): number {
    return this.totalWritten;
  }

  /** Atomically dump the buffer contents to a file (tmp + fsync + rename). */
  async dumpToFile(filePath: string): Promise<void> {
    await atomicWriteFile(filePath, this.readAll());
  }

  /** Synchronous atomic dump for process-exit handlers. */
  dumpToFileSync(filePath: string): void {
    atomicWriteFileSync(filePath, this.readAll());
  }

  /** Create a RingBuffer pre-filled from a file. Missing file → empty ring. */
  static loadFromFile(filePath: string, capacityBytes: number): RingBuffer {
    const rb = new RingBuffer(capacityBytes);
    try {
      const data = readFileSync(filePath);
      if (data.length > 0) rb.write(data);
    } catch {
      /* missing/unreadable → empty ring */
    }
    return rb;
  }

  /** Restore from a scrollback string into a fresh ring of the given ceiling. */
  static fromSnapshot(text: string, capacityBytes: number): RingBuffer {
    const rb = new RingBuffer(capacityBytes);
    if (text.length > 0) rb.write(text);
    return rb;
  }

  /** True if the filename is a tmp companion of an atomic dump. */
  static isTmpFile(name: string): boolean {
    return isTmpFile(name);
  }

  /** Best-effort cleanup of stale `.tmp.*` files left by an interrupted dump. */
  static async cleanupStaleTmpFiles(dir: string): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      return; // dir does not exist yet
    }
    await Promise.all(
      entries
        .filter((name) => isTmpFile(name))
        .map((name) => unlink(path.join(dir, name)).catch(() => {})),
    );
  }
}
