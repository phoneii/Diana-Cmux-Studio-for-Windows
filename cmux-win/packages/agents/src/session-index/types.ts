/**
 * Session-index types. A trimmed, platform-neutral shape of cmux's
 * `SessionEntry` (Sources/SessionIndexModels.swift) carrying just what the
 * resume UI needs: identity, title/preview, cwd/branch, mtime, and the native
 * resume command. Times are epoch milliseconds (JSON-friendly, no Date).
 */

export type SessionAgentId = "claude" | "codex" | "pi";

export interface SessionEntry {
  /** Stable UI id, e.g. `claude:/abs/path.jsonl` or `codex:/abs/rollout.jsonl`. */
  readonly id: string;
  readonly agent: SessionAgentId;
  /** The agent's own session id (passed to the resume command). */
  readonly sessionId: string;
  /** Display title (first user prompt, thread name, …); may be "". */
  readonly title: string;
  /** Short preview from the last message tail; may be undefined. */
  readonly preview?: string;
  readonly cwd?: string;
  readonly gitBranch?: string;
  /** Last-modified time, epoch ms. */
  readonly modifiedMs: number;
  /** Absolute path of the backing transcript file, if any. */
  readonly filePath?: string;
  /** Native resume argv (`claude --resume <id>`, `codex resume <id>`, …). */
  readonly resumeCommand: readonly string[];
  /** Agent-specific extras (model, approval policy, …). */
  readonly specifics?: Readonly<Record<string, string | undefined>>;
}

export interface ReadSessionsOptions {
  /** Restrict to sessions whose cwd matches this absolute path. */
  readonly cwdFilter?: string;
  /** Max entries to return (newest first). Default 200. */
  readonly limit?: number;
  /** Cap bytes read when tail-parsing a transcript for preview. Default 64 KiB. */
  readonly tailByteCap?: number;
}
