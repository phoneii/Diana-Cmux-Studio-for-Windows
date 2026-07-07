/**
 * Chunked serial writes for ConPTY-safe pastes.
 *
 * Portions adapted from wmux (https://github.com/amirlehmam/wmux), MIT License,
 * Copyright (c) amirlehmam. See THIRD_PARTY_NOTICES.md.
 *
 * ConPTY's input pipe silently drops bytes when a single write outruns the
 * foreground process. Splitting at ~1 KB keeps every chunk well under the pipe
 * buffer; `setImmediate` between chunks lets ConPTY drain without adding
 * perceptible latency. A per-surface promise chain serializes concurrent
 * writes so the bytes of one paste can never interleave with another's.
 *
 * This module is intentionally free of any node-pty dependency: the actual byte
 * sink and the liveness check are injected, so the queue policy is unit-testable
 * on any platform. The node-pty-touching host wires a real PTY in.
 */

/** Payloads at or below this length take the fast path (single write). */
export const CHUNK_THRESHOLD = 1024;

/** Maximum bytes handed to the sink per chunk on the slow (paste) path. */
export const CHUNK_SIZE = 1024;

/** Pure helper: split `data` into slices of at most `size` characters. */
export function splitIntoChunks(data: string, size: number = CHUNK_SIZE): string[] {
  if (size <= 0) throw new Error("chunk size must be positive");
  if (data.length === 0) return [];
  const chunks: string[] = [];
  for (let offset = 0; offset < data.length; offset += size) {
    chunks.push(data.slice(offset, offset + size));
  }
  return chunks;
}

export interface SerialWriterOptions {
  chunkSize?: number;
  threshold?: number;
}

/**
 * Serializes writes to a single surface with a fast path for small writes and a
 * chunked, drain-yielding slow path for large pastes.
 *
 * @param write   Byte sink. Should not throw; the host wraps `pty.write` in a
 *                try/catch so a PTY disposed mid-paste is a silent no-op.
 * @param isAlive Liveness probe. When it returns false mid-paste the remaining
 *                chunks are abandoned (the process is gone).
 */
export class SerialWriter {
  private chain: Promise<void> = Promise.resolve();
  private pendingChunks = 0;
  private readonly chunkSize: number;
  private readonly threshold: number;

  constructor(
    private readonly write: (data: string) => void,
    private readonly isAlive: () => boolean,
    options: SerialWriterOptions = {},
  ) {
    this.chunkSize = options.chunkSize ?? CHUNK_SIZE;
    this.threshold = options.threshold ?? CHUNK_THRESHOLD;
  }

  /** Number of chunked (slow-path) writes currently queued or in flight. */
  get pending(): number {
    return this.pendingChunks;
  }

  /**
   * Enqueue `data`. Small writes with an empty queue bypass the chain entirely
   * (typing latency is unchanged); everything else is appended behind any
   * in-flight chunked write so their bytes cannot interleave.
   */
  enqueue(data: string): void {
    if (data.length === 0) return;

    // Fast path: single keystrokes, control sequences and short responses skip
    // the queue so typing latency is unaffected.
    if (data.length <= this.threshold && this.pendingChunks === 0) {
      this.write(data);
      return;
    }

    // Slow path: long paste — enqueue behind any in-flight chunked writes.
    this.pendingChunks++;
    this.chain = this.chain
      .then(() => this.writeChunked(data))
      .finally(() => {
        this.pendingChunks = Math.max(0, this.pendingChunks - 1);
      });
  }

  /** Resolves once every queued write has drained (useful for tests/teardown). */
  drain(): Promise<void> {
    return this.chain;
  }

  private writeChunked(data: string): Promise<void> {
    return new Promise<void>((resolve) => {
      let offset = 0;
      const writeNext = (): void => {
        if (!this.isAlive() || offset >= data.length) {
          resolve();
          return;
        }
        const end = Math.min(offset + this.chunkSize, data.length);
        this.write(data.slice(offset, end));
        offset = end;
        setImmediate(writeNext);
      };
      writeNext();
    });
  }
}
