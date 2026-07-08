/**
 * @cmux-win/session-store — crash-safe session persistence for cmux-win.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux), MIT
 * License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md and
 * THIRD_PARTY_NOTICES.md.
 *
 *   - StateWriter    atomic (tmp+fsync+rename), debounced, corruption-tolerant
 *                    versioned JSON persistence with a migration hook.
 *   - RingBuffer     byte-bounded scrollback ring (continuous-capture path).
 *   - SessionStore   the app-facing facade: debounced snapshot save, per-surface
 *                    scrollback sidecars, crash-marker lock, prune.
 *
 * See INTEGRATION.md for the app wiring contract (save/restore flow).
 */

export {
  StateWriter,
  atomicWriteFile,
  atomicWriteFileSync,
  isTmpFile,
  TMP_SUFFIX_RE,
} from "./state-writer.js";
export type { StateEnvelope, LoadResult, StateWriterOptions } from "./state-writer.js";

export { RingBuffer } from "./ring-buffer.js";

export {
  SESSION_SCHEMA_VERSION,
  validateSession,
} from "./session-schema.js";
export type {
  Orientation,
  LeafNodeSnapshot,
  SplitNodeSnapshot,
  TreeNodeSnapshot,
  SurfaceSnapshot,
  WorkspaceSnapshot,
  CanvasPaneSnapshot,
  SessionSnapshot,
} from "./session-schema.js";

export { SessionStore, scrollbackFileBase } from "./session-store.js";
export type { SessionStoreOptions, LoadedSession } from "./session-store.js";
