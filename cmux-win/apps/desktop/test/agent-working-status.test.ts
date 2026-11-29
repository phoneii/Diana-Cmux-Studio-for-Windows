import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

const { AgentService } = await import("../src/main/agents/agent-service");

const title = (t: string) => `\x1b]0;${t}\x07`;
// What a working Claude pane streams between titles: spinner text and tool output, no OSC.
const repaint = "\x1b[24;1H\x1b[38;5;174m✻\x1b[1CThinking…\x1b[0m\x1b[25;1H  ⎿  Running tests\r\n";

function statusOf(svc: InstanceType<typeof AgentService>, id: string): string | undefined {
  return (svc as unknown as { view(): { surfaces: Record<string, { status: string }> } }).view().surfaces[id]?.status ?? "idle";
}

describe("agent working status (sidebar spinner / done)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("stays working through a long turn whose title is set once (no false 'done')", () => {
    const svc = new AgentService(() => {}, null, "C:\\nowhere");
    svc.attachSurface("surface:1", "workspace:1");
    svc.feed("surface:1", title("✳ Claude Code"));
    svc.feed("surface:1", title("◑ Fix the build"));
    expect(statusOf(svc, "surface:1")).toBe("running");
    // Minutes of work with the same title and only repaints in between.
    for (let i = 0; i < 120; i++) {
      vi.advanceTimersByTime(1_000);
      if (i % 7 === 0) svc.feed("surface:1", repaint);
    }
    expect(statusOf(svc, "surface:1")).toBe("running");
    svc.feed("surface:1", title("✳ Fix the build"));
    expect(statusOf(svc, "surface:1")).toBe("idle");
  });

  it("stops working when the agent exits back to the shell title", () => {
    const svc = new AgentService(() => {}, null, "C:\\nowhere");
    svc.attachSurface("surface:2", "workspace:1");
    svc.feed("surface:2", title("◐ Long task"));
    svc.feed("surface:2", title("C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
    expect(statusOf(svc, "surface:2")).toBe("idle");
  });

  it("footer-only agents (no title) still expire after the hold", () => {
    const svc = new AgentService(() => {}, null, "C:\\nowhere");
    svc.attachSurface("surface:3", "workspace:1");
    svc.feed("surface:3", "\x1b[1m• Working\x1b[0m (5s • Esc to interrupt)");
    expect(statusOf(svc, "surface:3")).toBe("running");
    vi.advanceTimersByTime(5_000);
    expect(statusOf(svc, "surface:3")).toBe("idle");
  });
});
