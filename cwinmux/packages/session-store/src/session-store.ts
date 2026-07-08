/**
 * SessionStore — crash-safe facade over StateWriter + per-surface scrollback
 * sidecars. This is the object the Electron main process talks to for M3
 * session restore (see INTEGRATION.md for the wiring contract).
 *
 * New cmux-win module (not ported), composed from the ported StateWriter and
 * RingBuffer patterns. Layout under `dir`:
 *
 *   session.json                  versioned envelope, small (no scrollback)
 *   session.lock                  present between beginSession() and
 *                                 markCleanShutdown() — its presence at the
 *                                 next launch means the last run crashed
 *   scrollback/<surface>.txt      one xterm serialize() dump per surface,
 *                                 written only when its content hash changes
 *
 * Keeping scrollback out of session.json keeps the hot debounced write small;
 * the (potentially hundreds-of-KB) scrollback files are rewritten only when
 * their content actually changes, in lock-step with the debounced JSON flush.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import * as path from "node:path";
import * as process from "node:process";
import {
  StateWriter,
  atomicWriteFileSync,
  type StateWriterOptions,
} from "./state-writer.js";
import {
  SESSION_SCHEMA_VERSION,
  validateSession,
  type SessionSnapshot,
  type SurfaceSnapshot,
} from "./session-schema.js";

export interface SessionStoreOptions {
  /** Trailing debounce for the JSON write (ms, default 1000). */
  debounceMs?: number;
  /** Max latency cap for a pending write (ms, default 5000). */
  maxDelayMs?: number;
  /** fsync writes before rename (default true). */
  durable?: boolean;
  /** Lazy migration hook for old schema versions. */
  migrate?: StateWriterOptions<SessionSnapshot>["migrate"];
  /** Injectable clock for tests. */
  clock?: () => number;
}

export interface LoadedSession {
  snapshot: SessionSnapshot;
  /** True when the previous run left a lock file behind (unclean shutdown). */
  unclean: boolean;
}

const SESSION_FILE = "session.json";
const LOCK_FILE = "session.lock";
const SCROLLBACK_DIR = "scrollback";
const SCROLLBACK_EXT = ".txt";

/** Map an arbitrary surface id to a filesystem-safe base name (NTFS-safe). */
export function scrollbackFileBase(surfaceId: string): string {
  // App ids look like "surface:1" → "surface-1". Replace any char that is not
  // safe on NTFS/POSIX. Collisions are not a concern for the app's id scheme.
  return surfaceId.replace(/[^A-Za-z0-9._-]/g, "-");
}

function sha1(text: string): string {
  return createHash("sha1").update(text, "utf8").digest("hex");
}

export class SessionStore {
  private readonly dir: string;
  private readonly lockPath: string;
  private readonly scrollbackDir: string;
  private readonly writer: StateWriter<SessionSnapshot>;

  /** Hashes of scrollback currently persisted on disk, keyed by surface id. */
  private readonly onDiskHash = new Map<string, string>();
  /** Scrollback text staged by the latest saveSnapshot, awaiting the flush. */
  private pendingScrollbacks = new Map<string, string>();
  /** Surface ids present in the latest staged snapshot (drives pruning). */
  private liveSurfaceIds = new Set<string>();
  /** Lock presence captured at construction — the previous run's marker. */
  private readonly priorLockExisted: boolean;

  constructor(dir: string, options: SessionStoreOptions = {}) {
    this.dir = dir;
    this.lockPath = path.join(dir, LOCK_FILE);
    this.scrollbackDir = path.join(dir, SCROLLBACK_DIR);
    this.priorLockExisted = existsSync(this.lockPath);

    this.writer = new StateWriter<SessionSnapshot>(path.join(dir, SESSION_FILE), {
      version: SESSION_SCHEMA_VERSION,
      debounceMs: options.debounceMs,
      maxDelayMs: options.maxDelayMs,
      durable: options.durable,
      validate: validateSession,
      migrate: options.migrate,
      clock: options.clock,
      // Flush changed scrollbacks + prune in lock-step with each JSON write.
      onBeforeWrite: () => this.flushScrollbacks(),
    });
  }

  /**
   * Stage a snapshot for a debounced, crash-safe save. Scrollback text is
   * stripped from the persisted JSON and routed to per-surface sidecar files
   * that are (re)written only when their content hash changes.
   */
  saveSnapshot(snapshot: SessionSnapshot): void {
    const payload = this.stripAndStage(snapshot);
    this.writer.save(payload);
  }

  /**
   * Build the persisted payload (scrollback removed, hashes recorded) and stage
   * changed scrollbacks + the live-surface set for the next flush.
   */
  private stripAndStage(snapshot: SessionSnapshot): SessionSnapshot {
    const pending = new Map<string, string>();
    const surfaces: Record<string, SurfaceSnapshot> = {};

    for (const [id, surface] of Object.entries(snapshot.surfaces)) {
      const text = surface.scrollback;
      let hash: string | null;
      if (typeof text === "string") {
        hash = sha1(text);
        // Only stage a rewrite when the content differs from what's on disk.
        if (this.onDiskHash.get(id) !== hash) pending.set(id, text);
      } else {
        // No scrollback supplied this cycle — preserve the existing reference.
        hash = surface.scrollbackHash ?? this.onDiskHash.get(id) ?? null;
      }
      // Persisted surface: drop the (large) scrollback text, keep the hash.
      surfaces[id] = {
        ...surface,
        scrollback: undefined,
        scrollbackHash: hash,
      };
    }

    this.pendingScrollbacks = pending;
    this.liveSurfaceIds = new Set(Object.keys(snapshot.surfaces));

    return { ...snapshot, surfaces };
  }

  /**
   * Write staged scrollbacks (atomically, synchronously) and prune sidecars for
   * surfaces no longer present. Invoked by StateWriter immediately before every
   * JSON write so the two stay consistent even on the sync exit path.
   */
  private flushScrollbacks(): void {
    if (this.pendingScrollbacks.size > 0) {
      for (const [id, text] of this.pendingScrollbacks) {
        const file = path.join(this.scrollbackDir, scrollbackFileBase(id) + SCROLLBACK_EXT);
        try {
          atomicWriteFileSync(file, text);
          this.onDiskHash.set(id, sha1(text));
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error(`[session-store] failed to write scrollback for ${id}:`, err);
        }
      }
      this.pendingScrollbacks = new Map();
    }
    this.prune();
  }

  /** Drop scrollback sidecars for surfaces that are no longer in the snapshot. */
  private prune(): void {
    if (this.liveSurfaceIds.size === 0 && !existsSync(this.scrollbackDir)) return;
    const liveBases = new Set([...this.liveSurfaceIds].map(scrollbackFileBase));
    let entries: string[];
    try {
      entries = readdirSync(this.scrollbackDir);
    } catch {
      return; // dir does not exist yet
    }
    for (const name of entries) {
      if (!name.endsWith(SCROLLBACK_EXT)) continue;
      const base = name.slice(0, -SCROLLBACK_EXT.length);
      if (!liveBases.has(base)) {
        try {
          unlinkSync(path.join(this.scrollbackDir, name));
        } catch {
          /* already gone */
        }
        // Drop the corresponding hash entry (id → base is 1:1 for app ids).
        for (const [id] of this.onDiskHash) {
          if (scrollbackFileBase(id) === base) this.onDiskHash.delete(id);
        }
      }
    }
  }

  /**
   * Load the latest snapshot, re-attaching each surface's scrollback from its
   * sidecar file. Returns null when there is nothing to restore. `unclean`
   * reflects whether the previous run crashed (lock file was left behind).
   */
  loadLatest(): LoadedSession | null {
    const result = this.writer.load();
    if (result === null) return null;
    const snapshot = result.payload;

    for (const [id, surface] of Object.entries(snapshot.surfaces)) {
      const file = path.join(this.scrollbackDir, scrollbackFileBase(id) + SCROLLBACK_EXT);
      let text: string | null = null;
      try {
        // load happens once at launch, so a sync read is fine here.
        text = readFileSync(file, "utf8");
      } catch {
        text = null;
      }
      surface.scrollback = text;
      // Seed the on-disk hash so a subsequent unchanged save skips rewriting.
      const hash = surface.scrollbackHash ?? (text !== null ? sha1(text) : null);
      if (hash !== null) this.onDiskHash.set(id, hash);
    }

    return { snapshot, unclean: this.priorLockExisted };
  }

  /** Begin a session: create the lock file that marks an in-progress run. */
  beginSession(): void {
    mkdirSync(this.dir, { recursive: true });
    const marker = JSON.stringify({ pid: process.pid, startedAt: Date.now() });
    try {
      atomicWriteFileSync(this.lockPath, marker, false);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[session-store] failed to write session lock:", err);
    }
  }

  /**
   * Mark a clean shutdown: flush pending state synchronously, then remove the
   * lock file so the next launch is not treated as a crash.
   */
  markCleanShutdown(): void {
    this.writer.flushSync();
    try {
      unlinkSync(this.lockPath);
    } catch {
      /* already gone */
    }
  }

  /** Flush pending debounced state now (async). */
  async flush(): Promise<void> {
    await this.writer.flush();
  }

  /** Synchronous flush for process-exit handlers. */
  flushSync(): void {
    this.writer.flushSync();
  }

  /** True if this launch follows an unclean shutdown (crash marker present). */
  get unclean(): boolean {
    return this.priorLockExisted;
  }

  /** Cancel timers without flushing (test teardown / abandon). */
  dispose(): void {
    this.writer.dispose();
  }
}
