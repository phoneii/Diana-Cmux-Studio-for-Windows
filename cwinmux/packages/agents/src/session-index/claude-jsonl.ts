/**
 * Claude Code session-index reader. Scans `~/.claude/projects/<encoded-cwd>/
 * <session-id>.jsonl` and extracts one `SessionEntry` per transcript, tolerant
 * of schema drift (every line parse is guarded). Modeled on cmux
 * `Sources/SessionIndexStore.swift` (extractClaudeMetadata / enumerate).
 */

import * as fs from "node:fs";
import { decodeClaudeProjectDir, encodeClaudeProjectDir } from "./paths.js";
import type { ReadSessionsOptions, SessionEntry } from "./types.js";

const CLAUDE_RESUME = (id: string): readonly string[] => ["claude", "--resume", id];

function joinPath(dir: string, name: string): string {
  const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
  return dir.replace(/[\\/]+$/, "") + sep + name;
}

function sessionIdFromFile(fileName: string): string {
  return fileName.replace(/\.jsonl$/i, "");
}

/** Extracts a usable title from a user message, dropping envelope/meta text. */
function claudeDisplayTitle(text: string, isMeta: boolean): string | undefined {
  if (isMeta) return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  // Skip local-command wrappers and system envelopes.
  if (/^<(command|local-command|system|user-instructions|environment)/i.test(trimmed)) return undefined;
  if (trimmed.startsWith("Caveat:")) return undefined;
  const oneLine = trimmed.replace(/\s+/g, " ");
  return oneLine.length > 140 ? oneLine.slice(0, 139) + "…" : oneLine;
}

interface Parsed {
  cwd?: string;
  branch?: string;
  model?: string;
  permissionMode?: string;
  title: string;
  preview?: string;
}

function textFromContent(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part && typeof part === "object" && (part as Record<string, unknown>).type === "text") {
        const t = (part as Record<string, unknown>).text;
        if (typeof t === "string" && t.trim()) return t;
      }
    }
  }
  return undefined;
}

function parseClaudeTranscript(raw: string, dirName: string): Parsed {
  const out: Parsed = { title: "" };
  const decoded = decodeClaudeProjectDir(dirName, (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  });
  if (decoded) out.cwd = decoded;

  const lines = raw.split("\n");
  let lastText: string | undefined;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    const isMeta = obj.isMeta === true;
    const type = obj.type;
    if (typeof obj.cwd === "string" && obj.cwd) out.cwd = obj.cwd;
    if (typeof obj.gitBranch === "string" && obj.gitBranch) out.branch = obj.gitBranch;
    if (typeof obj.permissionMode === "string" && obj.permissionMode) out.permissionMode = obj.permissionMode;

    const message = obj.message as Record<string, unknown> | undefined;
    if (type === "assistant" && message && typeof message.model === "string" && message.model) {
      out.model = message.model;
    }
    if (message) {
      const text = textFromContent(message.content);
      if (text) {
        lastText = text.trim();
        if (out.title === "" && type === "user" && message.role === "user") {
          const title = claudeDisplayTitle(text, isMeta);
          if (title) out.title = title;
        }
      }
    }
    // pr-link tail records.
    if (type === "pr-link" && typeof obj.gitBranch === "string" && obj.gitBranch) out.branch = obj.gitBranch;
  }

  if (lastText) {
    const oneLine = lastText.replace(/\s+/g, " ");
    out.preview = oneLine.length > 160 ? oneLine.slice(0, 159) + "…" : oneLine;
  }
  // Strip a trailing internal model tag like `[1m]`.
  if (out.model) {
    const bracket = out.model.indexOf("[");
    if (bracket >= 0) out.model = out.model.slice(0, bracket);
  }
  return out;
}

interface Candidate {
  filePath: string;
  fileName: string;
  dirName: string;
  mtimeMs: number;
}

function enumerateCandidates(projectsRoot: string, cwdFilter?: string): Candidate[] {
  const candidates: Candidate[] = [];
  const dirNames = cwdFilter
    ? [encodeClaudeProjectDir(cwdFilter)]
    : safeReaddir(projectsRoot);
  for (const dirName of dirNames) {
    const dirPath = joinPath(projectsRoot, dirName);
    let isDir = false;
    try {
      isDir = fs.statSync(dirPath).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) continue;
    for (const fileName of safeReaddir(dirPath)) {
      if (!fileName.toLowerCase().endsWith(".jsonl")) continue;
      const filePath = joinPath(dirPath, fileName);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(filePath).mtimeMs;
      } catch {
        continue;
      }
      candidates.push({ filePath, fileName, dirName, mtimeMs });
    }
  }
  return candidates;
}

function safeReaddir(p: string): string[] {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}

function readTail(filePath: string, byteCap: number): string {
  try {
    const size = fs.statSync(filePath).size;
    if (size <= byteCap) return fs.readFileSync(filePath, "utf8");
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(byteCap);
      fs.readSync(fd, buf, 0, byteCap, size - byteCap);
      // Drop a partial leading line.
      const text = buf.toString("utf8");
      const nl = text.indexOf("\n");
      return nl >= 0 ? text.slice(nl + 1) : text;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

/**
 * Reads Claude Code sessions from a projects root, newest first. Path is a
 * parameter (not derived) so tests point at fixture dirs and the app supplies
 * the resolved per-world path.
 */
export function readClaudeSessions(projectsRoot: string, opts: ReadSessionsOptions = {}): SessionEntry[] {
  const limit = opts.limit ?? 200;
  const tailByteCap = opts.tailByteCap ?? 64 * 1024;
  const candidates = enumerateCandidates(projectsRoot, opts.cwdFilter);
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const entries: SessionEntry[] = [];
  for (const c of candidates) {
    if (entries.length >= limit) break;
    const raw = readTail(c.filePath, tailByteCap);
    const parsed = parseClaudeTranscript(raw, c.dirName);
    if (opts.cwdFilter && parsed.cwd && parsed.cwd !== opts.cwdFilter) continue;
    const sessionId = sessionIdFromFile(c.fileName);
    entries.push({
      id: "claude:" + c.filePath,
      agent: "claude",
      sessionId,
      title: parsed.title,
      preview: parsed.preview,
      cwd: parsed.cwd,
      gitBranch: parsed.branch,
      modifiedMs: c.mtimeMs,
      filePath: c.filePath,
      resumeCommand: CLAUDE_RESUME(sessionId),
      specifics: { model: parsed.model, permissionMode: parsed.permissionMode },
    });
  }
  return entries;
}
