import { describe, it, expect, beforeAll, afterAll } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  readClaudeSessions,
  readCodexSessions,
  readAgentSessions,
  winToWslPath,
  wslToWinPath,
  encodeClaudeProjectDir,
  realCodexUserMessage,
} from "../src/session-index/index.js";

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "cwinmux-sidx-"));
});
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function writeLines(file: string, objs: unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, objs.map((o) => JSON.stringify(o)).join("\n") + "\n", "utf8");
}

describe("Claude JSONL reader", () => {
  it("reads a session with title, cwd, branch, model, and preview", () => {
    const projects = path.join(root, "claude", "projects");
    const cwd = "/work/myproj";
    const dir = path.join(projects, encodeClaudeProjectDir(cwd));
    writeLines(path.join(dir, "sess-123.jsonl"), [
      { type: "user", cwd, gitBranch: "main", message: { role: "user", content: "Fix the flaky test" } },
      { type: "assistant", message: { role: "assistant", model: "claude-opus-4-8[1m]", content: [{ type: "text", text: "On it." }] } },
      { type: "user", message: { role: "user", content: [{ type: "text", text: "Thanks, ship it" }] } },
    ]);
    const entries = readClaudeSessions(projects);
    expect(entries).toHaveLength(1);
    const e = entries[0]!;
    expect(e.agent).toBe("claude");
    expect(e.sessionId).toBe("sess-123");
    expect(e.title).toBe("Fix the flaky test");
    expect(e.cwd).toBe(cwd);
    expect(e.gitBranch).toBe("main");
    expect(e.specifics?.model).toBe("claude-opus-4-8"); // [1m] stripped
    expect(e.preview).toBe("Thanks, ship it");
    expect(e.resumeCommand).toEqual(["claude", "--resume", "sess-123"]);
  });

  it("tolerates schema drift (garbage + partial lines) without throwing", () => {
    const projects = path.join(root, "claude2", "projects");
    const dir = path.join(projects, encodeClaudeProjectDir("/x"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "s.jsonl"),
      'not json\n{"type":"user","message":{"role":"user","content":"hello"}}\n{broken\n',
      "utf8",
    );
    const entries = readClaudeSessions(projects);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.title).toBe("hello");
  });

  it("filters by cwd (only the encoded project dir is scanned)", () => {
    const projects = path.join(root, "claude3", "projects");
    writeLines(path.join(projects, encodeClaudeProjectDir("/a"), "a.jsonl"), [
      { type: "user", cwd: "/a", message: { role: "user", content: "in a" } },
    ]);
    writeLines(path.join(projects, encodeClaudeProjectDir("/b"), "b.jsonl"), [
      { type: "user", cwd: "/b", message: { role: "user", content: "in b" } },
    ]);
    const only = readClaudeSessions(projects, { cwdFilter: "/a" });
    expect(only.map((e) => e.title)).toEqual(["in a"]);
  });

  it("returns [] for a missing projects root", () => {
    expect(readClaudeSessions(path.join(root, "nope", "projects"))).toEqual([]);
  });
});

describe("Codex JSONL reader (no SQLite)", () => {
  it("parses a rollout's session_meta / turn_context / thread_name", () => {
    const sessions = path.join(root, "codex", "sessions");
    writeLines(path.join(sessions, "2026", "07", "08", "rollout-abc.jsonl"), [
      { type: "session_meta", payload: { id: "cx-9", cwd: "/srv/app", git: { branch: "feat/x" } } },
      { type: "turn_context", payload: { model: "gpt-5-codex", approval_policy: "on-request", sandbox_policy: { type: "workspace-write" }, effort: "high" } },
      { type: "event_msg", payload: { type: "user_message", message: "<environment_context>ignore me" } },
      { type: "event_msg", payload: { type: "user_message", message: "Add a health endpoint" } },
      { type: "event_msg", payload: { type: "thread_name_updated", thread_name: "Health endpoint" } },
    ]);
    const entries = readCodexSessions(sessions);
    expect(entries).toHaveLength(1);
    const e = entries[0]!;
    expect(e.sessionId).toBe("cx-9");
    expect(e.title).toBe("Health endpoint"); // thread name wins over first message
    expect(e.cwd).toBe("/srv/app");
    expect(e.gitBranch).toBe("feat/x");
    expect(e.specifics).toMatchObject({
      model: "gpt-5-codex",
      approvalPolicy: "on-request",
      sandboxMode: "workspace-write",
      effort: "high",
    });
    expect(e.resumeCommand).toEqual(["codex", "resume", "cx-9"]);
  });

  it("falls back to the first real user message when no thread name is set", () => {
    const sessions = path.join(root, "codex2", "sessions");
    writeLines(path.join(sessions, "r.jsonl"), [
      { type: "session_meta", payload: { id: "cx-1", cwd: "/p" } },
      { type: "event_msg", payload: { type: "user_message", message: "First real prompt" } },
    ]);
    expect(readCodexSessions(sessions)[0]!.title).toBe("First real prompt");
  });

  it("realCodexUserMessage drops system envelopes", () => {
    expect(realCodexUserMessage("<user_instructions>...")).toBeUndefined();
    expect(realCodexUserMessage("Do the thing")).toBe("Do the thing");
  });
});

describe("readAgentSessions dispatch", () => {
  it("routes claude/codex through their readers and returns [] for Pi (index kind none)", () => {
    const home = path.join(root, "world");
    // Claude
    writeLines(path.join(home, ".claude", "projects", encodeClaudeProjectDir("/z"), "z.jsonl"), [
      { type: "user", cwd: "/z", message: { role: "user", content: "hi" } },
    ]);
    // Codex
    writeLines(path.join(home, ".codex", "sessions", "r.jsonl"), [
      { type: "session_meta", payload: { id: "c1", cwd: "/z" } },
    ]);
    const ctx = { platform: "posix", home } as const;
    expect(readAgentSessions("claude", ctx).length).toBe(1);
    expect(readAgentSessions("codex", ctx).length).toBe(1);
    expect(readAgentSessions("pi", ctx)).toEqual([]);
    expect(readAgentSessions("nope", ctx)).toEqual([]);
  });
});

describe("WSL path translation", () => {
  it("winToWslPath maps drive paths", () => {
    expect(winToWslPath("C:\\Users\\a\\proj")).toBe("/mnt/c/Users/a/proj");
    expect(winToWslPath("D:/data")).toBe("/mnt/d/data");
    expect(winToWslPath("/already/posix")).toBeUndefined();
  });

  it("wslToWinPath maps /mnt and \\\\wsl$ UNC", () => {
    expect(wslToWinPath("/mnt/c/Users/a")).toBe("C:\\Users\\a");
    expect(wslToWinPath("/home/a/proj", "Ubuntu")).toBe("\\\\wsl$\\Ubuntu\\home\\a\\proj");
    expect(wslToWinPath("/home/a/proj")).toBeUndefined();
  });
});
