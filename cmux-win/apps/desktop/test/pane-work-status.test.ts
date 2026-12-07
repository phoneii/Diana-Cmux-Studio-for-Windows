import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }));

const { AgentService } = await import("../src/main/agents/agent-service");
const { TranscriptWork } = await import("../src/main/agents/transcript-work");
const { activityOf, topActivity } = await import("../src/renderer/project-activity");

// Shapes copied from real Claude Code 2.1.334-2.1.337 transcripts (2026-12-07), trimmed.
const SID = "1d52b26e-e3cd-46a3-a517-f4fdb24d81e0";
const use = (id: string, name: string, at: string) =>
  JSON.stringify({ isSidechain: false, type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] } });
const result = (id: string, at: string, toolUseResult?: object) =>
  JSON.stringify({ isSidechain: false, type: "user", timestamp: at, message: { role: "user", content: [{ tool_use_id: id, type: "tool_result", content: "ok" }] }, ...(toolUseResult ? { toolUseResult } : {}) });
const notified = (id: string, at: string) =>
  JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: at, sessionId: SID, content: `<task-notification>\n<task-id>aa0d3e0ad18a138d8</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>` });
const launched = { isAsync: true, status: "async_launched", agentId: "aa0d3e0ad18a138d8" };

const START = Date.parse("2026-12-07T01:00:00Z");
const T = (min: number) => new Date(START + min * 60_000).toISOString();
const title = (t: string) => `\x1b]0;${t}\x07`;

describe("TranscriptWork: what the transcript says the pane is doing", () => {
  it("an AskUserQuestion is a question until the owner answers", () => {
    const w = new TranscriptWork("x", START);
    w.line(use("toolu_q", "AskUserQuestion", T(1)));
    expect(w.state(START + 120_000)).toEqual({ asking: "question", agents: 0 });
    w.line(result("toolu_q", T(19)));
    expect(w.state(START + 20 * 60_000)).toEqual({ asking: null, agents: 0 });
  });

  it("a background agent runs until its task-notification arrives", () => {
    const w = new TranscriptWork("x", START);
    w.line(use("toolu_a", "Agent", T(1)));
    expect(w.state(START + 70_000).agents).toBe(1); // foreground call still open
    w.line(result("toolu_a", T(1), launched));
    expect(w.state(START + 70_000).agents).toBe(1); // launched in the background
    w.line(notified("toolu_a", T(5)));
    expect(w.state(START + 6 * 60_000).agents).toBe(0);
  });

  it("a call left without a result stops counting once a new message arrives", () => {
    const w = new TranscriptWork("x", START);
    w.line(use("toolu_b", "Bash", T(1)));
    w.line(use("toolu_a", "Agent", T(1)));
    w.line(JSON.stringify({ isSidechain: false, type: "user", timestamp: T(2), message: { role: "user", content: "ทำต่อเลย" } }));
    expect(w.state(START + 3 * 60_000)).toEqual({ asking: null, agents: 1 });
  });

  it("calls from before this claude process started do not count", () => {
    const w = new TranscriptWork("x", START + 30 * 60_000);
    w.line(use("toolu_old", "AskUserQuestion", T(1)));
    w.line(use("toolu_bg", "Agent", T(2)));
    w.line(result("toolu_bg", T(2), launched));
    expect(w.state(START + 31 * 60_000)).toEqual({ asking: null, agents: 0 });
  });

  it("reads only new bytes and waits for a line to be complete", () => {
    const dir = mkdtempSync(join(tmpdir(), "pane-work-"));
    try {
      const file = join(dir, "chat.jsonl");
      writeFileSync(file, `${use("toolu_q", "AskUserQuestion", T(1))}\n`);
      const w = new TranscriptWork(file, START);
      w.read();
      expect(w.state(START).asking).toBe("question");
      const line = result("toolu_q", T(2));
      appendFileSync(file, line.slice(0, 40));
      w.read();
      expect(w.state(START).asking).toBe("question");
      appendFileSync(file, `${line.slice(40)}\n`);
      w.read();
      expect(w.state(START).asking).toBe(null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pane status from the transcript and shell marks", () => {
  let home: string;
  let file: string;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START + 2 * 60_000);
    home = mkdtempSync(join(tmpdir(), "pane-home-"));
    mkdirSync(join(home, ".claude", "projects", "proj"), { recursive: true });
    file = join(home, ".claude", "projects", "proj", `${SID}.jsonl`);
    writeFileSync(file, "");
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  });

  function service() {
    const svc = new AgentService(() => {}, null, "C:\\nowhere");
    svc.setChatSource(() => ({ sessionId: SID, cwd: "proj", configDir: null, pid: 42, startedAt: START }));
    svc.watchTranscripts(home);
    svc.attachSurface("surface:1", "workspace:1");
    return svc;
  }
  const view = (svc: InstanceType<typeof AgentService>) =>
    (svc as unknown as { view(): { surfaces: Record<string, { status: string; command?: boolean }> } }).view().surfaces["surface:1"];

  it("a pane waiting on a question shows awaiting-input (blue), not idle", () => {
    const svc = service();
    svc.feed("surface:1", title("◐ Plan the job"));
    appendFileSync(file, `${use("toolu_q", "AskUserQuestion", T(1))}\n`);
    svc.feed("surface:1", title("✳ Plan the job"));
    vi.advanceTimersByTime(2_000);
    expect(view(svc)?.status).toBe("awaiting-input");
    appendFileSync(file, `${result("toolu_q", T(2))}\n`);
    svc.feed("surface:1", title("◐ Plan the job"));
    expect(view(svc)?.status).toBe("running");
  });

  it("a tool left open while the title is idle is a permission dialog", () => {
    const svc = service();
    svc.feed("surface:1", title("◐ Deploy"));
    appendFileSync(file, `${use("toolu_b", "Bash", T(1))}\n`);
    vi.advanceTimersByTime(2_000);
    expect(view(svc)?.status).toBe("running"); // the tool runs while the title spins
    svc.feed("surface:1", title("✳ Deploy"));
    expect(view(svc)?.status).toBe("awaiting-input");
  });

  it("stays working while background subagents run after the turn ends", () => {
    const svc = service();
    svc.feed("surface:1", title("◐ Research"));
    appendFileSync(file, `${use("toolu_a", "Agent", T(1))}\n${result("toolu_a", T(1), launched)}\n`);
    svc.feed("surface:1", title("✳ Research"));
    vi.advanceTimersByTime(2_000);
    expect(view(svc)?.status).toBe("running");
    appendFileSync(file, `${notified("toolu_a", T(3))}\n`);
    vi.advanceTimersByTime(2_000);
    expect(view(svc)?.status).toBe("idle");
  });

  it("a SubagentStop hook does not end the main agent's turn", () => {
    const svc = new AgentService(() => {}, null, "C:\\nowhere");
    svc.attachSurface("surface:1", "workspace:1");
    const hook = (event: string) => (svc as unknown as { handleHook(p: object): unknown }).handleHook({ agent: "claude", event, surfaceId: "surface:1" });
    svc.feed("surface:1", title("◐ Research"));
    hook("SubagentStop");
    expect(view(svc)?.status).toBe("running");
  });

  it("a shell command shows as running until the prompt returns; claude itself does not", () => {
    const svc = new AgentService(() => {}, null, "C:\\nowhere");
    svc.attachSurface("surface:1", "workspace:1");
    svc.promptMark("surface:1", "C");
    expect(view(svc)?.command).toBe(true);
    svc.promptMark("surface:1", "D");
    expect(view(svc)?.command ?? false).toBe(false);
    vi.advanceTimersByTime(10);
    svc.promptMark("surface:1", "C"); // the owner types `claude`
    vi.advanceTimersByTime(10);
    svc.feed("surface:1", title("✳ Claude Code"));
    expect(view(svc)?.command ?? false).toBe(false);
  });
});

describe("sidebar activity", () => {
  it("a running shell command is its own state, below every AI state", () => {
    expect(activityOf("idle", false, true)).toBe("command");
    expect(activityOf("idle", true, true)).toBe("done");
    expect(activityOf("awaiting-input", false, true)).toBe("waiting");
    expect(topActivity(["a", "b"], { a: "command", b: "done" })).toEqual({ activity: "done", surfaceId: "b" });
  });
});
