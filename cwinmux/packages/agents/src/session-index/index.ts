/**
 * Session index — reads agent transcripts into `SessionEntry`s for the resume
 * UI, and resolves an agent's transcript locations per world.
 *
 * Pi has no native transcript index in cmux (sessionIndex.kind = none); its
 * resume record lives in the hook session store (`~/.cmuxterm/pi-hook-sessions
 * .json`), written app-side, not read here.
 */

import { agentById, type PlatformCtx } from "../catalog.js";
import { indexPathsFor } from "./paths.js";
import { readClaudeSessions } from "./claude-jsonl.js";
import { readCodexSessions } from "./codex-jsonl.js";
import type { ReadSessionsOptions, SessionEntry } from "./types.js";

export type { SessionEntry, SessionAgentId, ReadSessionsOptions } from "./types.js";
export { readClaudeSessions } from "./claude-jsonl.js";
export { readCodexSessions, realCodexUserMessage } from "./codex-jsonl.js";
export {
  indexPathsFor,
  winToWslPath,
  wslToWinPath,
  encodeClaudeProjectDir,
  decodeClaudeProjectDir,
} from "./paths.js";

/**
 * Reads sessions for one agent in one world, resolving the transcript root
 * from the catalog. Returns [] for agents whose index kind is `none` (Pi) or
 * for stubs. `claude-jsonl` uses the `projects` path; `codex-sqlite` uses the
 * `sessions` (JSONL) path — SQLite is not required (see codex-jsonl.ts).
 */
export function readAgentSessions(
  agentId: string,
  ctx: PlatformCtx,
  opts: ReadSessionsOptions = {},
): SessionEntry[] {
  const entry = agentById(agentId);
  if (!entry) return [];
  const paths = indexPathsFor(agentId, ctx);
  switch (entry.sessionIndex.kind) {
    case "claude-jsonl": {
      const projects = paths[0];
      return projects ? readClaudeSessions(projects, opts) : [];
    }
    case "codex-sqlite": {
      // paths[0] is the JSONL sessions root; paths[1] is the optional DB.
      const sessions = paths[0];
      return sessions ? readCodexSessions(sessions, opts) : [];
    }
    case "none":
    default:
      return [];
  }
}
