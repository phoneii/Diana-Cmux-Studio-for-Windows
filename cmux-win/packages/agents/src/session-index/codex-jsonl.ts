/**
 * Codex session-index reader — file-level parse of the JSONL rollouts under
 * `~/.codex/sessions/**​/*.jsonl`, modeled on cmux's disk-scan fallback
 * (Sources/SessionIndexStore.swift extractCodexMetadata / peekCodexSessionMeta).
 *
 * sql.js DECISION: NOT needed. cmux's PRIMARY path queries `state_5.sqlite`
 * (`threads` table) purely as a pre-extracted speed cache — every field it
 * exposes (id, cwd, git branch, model, approval, sandbox, effort, thread name,
 * first user message) is present in the rollout JSONL and parsed here without a
 * native/WASM SQLite driver. The SQLite DB is an OPTIONAL future optimization
 * for very large histories; the JSONL scan is authoritative and dependency-free.
 * See ATTRIBUTION.md.
 */

import * as fs from "node:fs";
import type { ReadSessionsOptions, SessionEntry } from "./types.js";

const CODEX_RESUME = (id: string): readonly string[] => ["codex", "resume", id];

function join(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.replace(/[\\/]+$/, "") + sep + name;
}

/** Drops Codex system-envelope wrappers so they never become a title. */
export function realCodexUserMessage(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const envelopes = ["<environment_context", "<user_instructions", "<permissions", "<system", "# AGENTS.md"];
  if (envelopes.some((p) => trimmed.startsWith(p))) return undefined;
  return trimmed;
}

interface Parsed {
  sessionId: string;
  cwd?: string;
  branch?: string;
  model?: string;
  approvalPolicy?: string;
  sandboxMode?: string;
  effort?: string;
  threadName?: string;
  firstUserMessage: string;
}

function parseCodexRollout(raw: string): Parsed {
  const out: Parsed = { sessionId: "", firstUserMessage: "" };
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    const type = obj.type;
    const p = obj.payload as Record<string, unknown> | undefined;
    if (type === "session_meta" && p) {
      if (typeof p.cwd === "string" && p.cwd) out.cwd = p.cwd;
      if (typeof p.id === "string" && p.id) out.sessionId = p.id;
      const git = p.git as Record<string, unknown> | undefined;
      if (git && typeof git.branch === "string" && git.branch) out.branch = git.branch;
    } else if (type === "turn_context" && p) {
      if (typeof p.model === "string" && p.model) out.model = p.model;
      if (typeof p.approval_policy === "string" && p.approval_policy) out.approvalPolicy = p.approval_policy;
      const sandbox = p.sandbox_policy as Record<string, unknown> | undefined;
      if (sandbox && typeof sandbox.type === "string" && sandbox.type) out.sandboxMode = sandbox.type;
      if (typeof p.effort === "string" && p.effort) out.effort = p.effort;
    } else if (type === "event_msg" && p) {
      if (p.type === "thread_name_updated" && typeof p.thread_name === "string" && p.thread_name) {
        out.threadName = p.thread_name;
      }
      if (out.firstUserMessage === "" && p.type === "user_message" && typeof p.message === "string") {
        out.firstUserMessage = p.message;
      }
    }
  }
  return out;
}

interface Candidate {
  filePath: string;
  mtimeMs: number;
}

function walk(root: string, out: Candidate[], depth = 0): void {
  if (depth > 8) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(root, e.name);
    if (e.isDirectory()) {
      walk(full, out, depth + 1);
    } else if (e.isFile() && e.name.toLowerCase().endsWith(".jsonl")) {
      try {
        out.push({ filePath: full, mtimeMs: fs.statSync(full).mtimeMs });
      } catch {
        /* skip */
      }
    }
  }
}

/**
 * Reads Codex sessions from a sessions root, newest first. `sessionsRoot` is
 * `~/.codex/sessions` (resolved per world by the caller).
 */
export function readCodexSessions(sessionsRoot: string, opts: ReadSessionsOptions = {}): SessionEntry[] {
  const limit = opts.limit ?? 200;
  const candidates: Candidate[] = [];
  walk(sessionsRoot, candidates);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const entries: SessionEntry[] = [];
  for (const c of candidates) {
    if (entries.length >= limit) break;
    let raw: string;
    try {
      raw = fs.readFileSync(c.filePath, "utf8");
    } catch {
      continue;
    }
    const parsed = parseCodexRollout(raw);
    if (opts.cwdFilter && parsed.cwd !== opts.cwdFilter) continue;
    const sessionId = parsed.sessionId || c.filePath;
    const title = parsed.threadName || realCodexUserMessage(parsed.firstUserMessage) || "";
    entries.push({
      id: "codex:" + c.filePath,
      agent: "codex",
      sessionId,
      title,
      cwd: parsed.cwd,
      gitBranch: parsed.branch,
      modifiedMs: c.mtimeMs,
      filePath: c.filePath,
      resumeCommand: CODEX_RESUME(sessionId),
      specifics: {
        model: parsed.model,
        approvalPolicy: parsed.approvalPolicy,
        sandboxMode: parsed.sandboxMode,
        effort: parsed.effort,
      },
    });
  }
  return entries;
}
