/**
 * StateWriter — atomic, debounced, corruption-tolerant JSON state persistence.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux), MIT
 * License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md and the
 * repo-level THIRD_PARTY_NOTICES.md.
 *
 * Ported patterns (faithful):
 *   - Atomic writes: write to `${path}.tmp.<pid>.<n>`, fsync the fd, rename
 *     into place (rename is atomic on a single volume). A reader never
 *     observes a half-written file — the rename either happened or it did not
 *     (wmux `RingBuffer.dumpToFile` / `util/atomicWrite/core.ts`).
 *   - Debounced saves that coalesce bursts to the latest snapshot
 *     (wmux `StateWriter.saveDebounced`). This port adds a max-latency cap so
 *     a steady stream of writes still gets flushed within a bound.
 *   - Sync flush path for process-exit handlers (wmux `StateWriter.flushSync`).
 *   - Corruption tolerance on load: invalid JSON / failed validation quarantines
 *     the offending file to a `.corrupt-<ts>` sidecar and returns null, instead
 *     of throwing or silently overwriting the evidence (wmux
 *     `util/atomicWrite/quarantine.ts`, condensed to a sidecar rename).
 *
 * cmux-win additions: generic over the payload type, a versioned envelope
 * `{ version, savedAt, payload }`, a lazy migration hook, and an `onBeforeWrite`
 * hook the SessionStore uses to flush changed scrollback sidecars in lock-step
 * with the debounced JSON flush.
 *
 * Node stdlib only (fs/path/crypto) — importable from the Electron main process
 * or a future daemon without pulling in Electron.
 */

import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import * as path from "node:path";
import * as process from "node:process";

/** Envelope written to disk. `payload` is the caller's typed state. */
export interface StateEnvelope<T> {
  version: number;
  /** Epoch milliseconds the snapshot was written. */
  savedAt: number;
  payload: T;
}

/** Result of a successful (or migrated) load. */
export interface LoadResult<T> {
  payload: T;
  version: number;
  savedAt: number;
}

export interface StateWriterOptions<T> {
  /** Schema version stamped into every envelope written. */
  version: number;
  /** Trailing debounce delay in ms (default 1000). */
  debounceMs?: number;
  /**
   * Max latency cap in ms (default 5000): a pending write is never delayed
   * more than this long past the first `save()` that staged it, even under a
   * continuous stream of `save()` calls that keeps resetting the trailing timer.
   */
  maxDelayMs?: number;
  /** fsync the tmp fd before rename (default true) for power-loss durability. */
  durable?: boolean;
  /** Post-parse type guard. A false result is treated as corruption. */
  validate?: (payload: unknown) => payload is T;
  /**
   * Lazy migration hook. Called when the on-disk envelope version is less than
   * `version`. Return the migrated payload, or null to treat as unrecoverable.
   */
  migrate?: (payload: unknown, fromVersion: number) => T | null;
  /**
   * Hook run synchronously immediately before each actual disk write (both the
   * debounced/async path and the sync-flush path). SessionStore uses this to
   * write changed scrollback sidecars atomically in the same flush window.
   */
  onBeforeWrite?: () => void;
  /** Injectable clock for tests (defaults to Date.now). */
  clock?: () => number;
}

// ── Atomic write primitives (exported; reused by RingBuffer/SessionStore) ──

let tmpCounter = 0;
function makeTmpPath(targetPath: string): string {
  tmpCounter = (tmpCounter + 1) >>> 0;
  return `${targetPath}.tmp.${process.pid}.${tmpCounter}`;
}

/** Matches the tmp companions produced by the atomic writers below. */
export const TMP_SUFFIX_RE = /\.tmp\.\d+\.\d+$/;

/** True if the filename is a tmp companion of an atomic write. */
export function isTmpFile(name: string): boolean {
  return TMP_SUFFIX_RE.test(name);
}

/**
 * Atomically write `data` (Buffer or string) to `filePath`: write a sibling tmp
 * file in the SAME directory (so rename is intra-volume — cross-device renames
 * fail with EXDEV), optionally fsync it, then rename over the destination. On
 * failure the tmp file is best-effort removed.
 */
export async function atomicWriteFile(
  filePath: string,
  data: Buffer | string,
  durable = true,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = makeTmpPath(filePath);
  try {
    if (durable) {
      const handle = await open(tmpPath, "w", 0o600);
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } else {
      await writeFile(tmpPath, data, { mode: 0o600 });
    }
    await rename(tmpPath, filePath);
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      /* tmp may already be gone */
    }
    throw err;
  }
}

/** Synchronous {@link atomicWriteFile}. Used by process-exit handlers. */
export function atomicWriteFileSync(
  filePath: string,
  data: Buffer | string,
  durable = true,
): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = makeTmpPath(filePath);
  try {
    const fd = openSync(tmpPath, "w", 0o600);
    try {
      writeSync(fd, data as never);
      if (durable) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      /* tmp may already be gone */
    }
    throw err;
  }
}

/** Strip prototype-pollution keys during JSON.parse (matches wmux reviver). */
function jsonReviver(key: string, value: unknown): unknown {
  if (key === "__proto__" || key === "constructor" || key === "prototype") {
    return undefined;
  }
  return value;
}

export class StateWriter<T> {
  private readonly filePath: string;
  private readonly version: number;
  private readonly debounceMs: number;
  private readonly maxDelayMs: number;
  private readonly durable: boolean;
  private readonly validate?: (payload: unknown) => payload is T;
  private readonly migrate?: (payload: unknown, fromVersion: number) => T | null;
  private readonly onBeforeWrite?: () => void;
  private readonly clock: () => number;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private firstPendingAt: number | null = null;
  private pending: T | null = null;
  private hasPending = false;
  /** Serializes async writes so two flushes never race the same tmp/rename. */
  private writeChain: Promise<void> = Promise.resolve();

  constructor(filePath: string, options: StateWriterOptions<T>) {
    this.filePath = filePath;
    this.version = options.version;
    this.debounceMs = options.debounceMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 5000;
    this.durable = options.durable ?? true;
    this.validate = options.validate;
    this.migrate = options.migrate;
    this.onBeforeWrite = options.onBeforeWrite;
    this.clock = options.clock ?? Date.now;
  }

  /** Stage `payload` for a debounced write, coalescing to the latest snapshot. */
  save(payload: T): void {
    this.pending = payload;
    this.hasPending = true;

    const now = this.clock();
    if (this.firstPendingAt === null) this.firstPendingAt = now;

    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    const sinceFirst = now - this.firstPendingAt;
    // Trailing debounce, but never wait longer than maxDelayMs past the first
    // staged snapshot.
    const delay = Math.min(this.debounceMs, Math.max(0, this.maxDelayMs - sinceFirst));
    this.debounceTimer = setTimeout(() => {
      void this.fire();
    }, delay);
  }

  /** Debounce timer callback: capture the pending snapshot and write it. */
  private fire(): Promise<void> {
    this.debounceTimer = null;
    this.firstPendingAt = null;
    if (!this.hasPending) return Promise.resolve();
    const payload = this.pending as T;
    this.hasPending = false;
    this.pending = null;
    return this.enqueueWrite(payload);
  }

  private enqueueWrite(payload: T): Promise<void> {
    this.writeChain = this.writeChain.then(async () => {
      try {
        this.onBeforeWrite?.();
        const envelope: StateEnvelope<T> = {
          version: this.version,
          savedAt: this.clock(),
          payload,
        };
        await atomicWriteFile(
          this.filePath,
          JSON.stringify(envelope, null, 2),
          this.durable,
        );
      } catch (err) {
        // Never let a background write rejection become an unhandled rejection;
        // callers that need the failure signal use flush().
        // eslint-disable-next-line no-console
        console.error("[session-store] StateWriter async write failed:", err);
      }
    });
    return this.writeChain;
  }

  /** Write `payload` immediately (async), bypassing the debounce. */
  async saveImmediate(payload: T): Promise<void> {
    this.cancelTimer();
    this.hasPending = false;
    this.pending = null;
    this.onBeforeWrite?.();
    const envelope: StateEnvelope<T> = {
      version: this.version,
      savedAt: this.clock(),
      payload,
    };
    await atomicWriteFile(
      this.filePath,
      JSON.stringify(envelope, null, 2),
      this.durable,
    );
  }

  /**
   * Flush any pending debounced write now (async). Resolves once the write
   * (and any already-queued writes) have completed.
   */
  async flush(): Promise<void> {
    this.cancelTimer();
    this.firstPendingAt = null;
    if (this.hasPending) {
      const payload = this.pending as T;
      this.hasPending = false;
      this.pending = null;
      await this.enqueueWrite(payload);
    } else {
      await this.writeChain;
    }
  }

  /**
   * Synchronous flush for process-exit handlers (`before-quit`, `exit`), where
   * the event loop will not run microtasks. Writes the pending snapshot inline.
   */
  flushSync(): void {
    this.cancelTimer();
    this.firstPendingAt = null;
    if (!this.hasPending) return;
    const payload = this.pending as T;
    this.hasPending = false;
    this.pending = null;
    try {
      this.onBeforeWrite?.();
      const envelope: StateEnvelope<T> = {
        version: this.version,
        savedAt: this.clock(),
        payload,
      };
      atomicWriteFileSync(
        this.filePath,
        JSON.stringify(envelope, null, 2),
        this.durable,
      );
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[session-store] StateWriter flushSync write failed:", err);
    }
  }

  /**
   * Load the persisted state. Returns null when the file is missing, empty,
   * unparseable, or fails validation. Corrupt (but present) files are moved
   * aside to a `.corrupt-<ts>` sidecar so the next write does not destroy the
   * evidence and a reader can inspect it.
   */
  load(): LoadResult<T> | null {
    let raw: string;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch {
      return null; // missing file — first launch
    }
    if (raw.trim().length === 0) return null;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw, jsonReviver);
    } catch {
      this.quarantine();
      return null;
    }

    const envelope = this.asEnvelope(parsed);
    if (envelope === null) {
      this.quarantine();
      return null;
    }

    let payload: unknown = envelope.payload;
    let version = envelope.version;
    if (version < this.version && this.migrate) {
      const migrated = this.migrate(payload, version);
      if (migrated === null) {
        this.quarantine();
        return null;
      }
      payload = migrated;
      version = this.version;
    }

    if (this.validate && !this.validate(payload)) {
      this.quarantine();
      return null;
    }

    return { payload: payload as T, version, savedAt: envelope.savedAt };
  }

  /** Absolute path of the state file (SessionStore derives sibling paths). */
  getFilePath(): string {
    return this.filePath;
  }

  /** Cancel the debounce timer without writing (dispose without flush). */
  dispose(): void {
    this.cancelTimer();
    this.firstPendingAt = null;
    this.hasPending = false;
    this.pending = null;
  }

  private cancelTimer(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private asEnvelope(parsed: unknown): StateEnvelope<unknown> | null {
    if (typeof parsed !== "object" || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj["version"] !== "number") return null;
    if (typeof obj["savedAt"] !== "number") return null;
    if (!("payload" in obj)) return null;
    return {
      version: obj["version"],
      savedAt: obj["savedAt"],
      payload: obj["payload"],
    };
  }

  private quarantine(): void {
    const dest = `${this.filePath}.corrupt-${this.clock()}`;
    try {
      renameSync(this.filePath, dest);
      // eslint-disable-next-line no-console
      console.error(
        `[session-store] quarantined corrupt state file to ${dest}`,
      );
    } catch {
      /* best-effort — file may have vanished */
    }
  }
}
