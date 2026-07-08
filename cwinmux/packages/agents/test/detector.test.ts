/**
 * Ported from wmux `AgentDetector.test.ts` (MIT, © 2025 openwong2kim; see
 * ATTRIBUTION.md), plus new Codex/Pi fixtures and box-drawing anchoring tests.
 */
import { describe, it, expect, vi } from "vitest";
import { AgentDetector } from "../src/detector.js";

describe("AgentDetector", () => {
  describe("agent status emission", () => {
    it('emits "running" once when the gate matches (banner alone confirms the agent)', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code v2.1.172\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ agent: "Claude Code", status: "running" });
      expect(det.getLastAgent()).toBe("Claude Code");
      det.feed("Claude Code v2.1.172\n");
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it("gate-matches a banner that never completes a line (cursor-move TUI)", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code v2.1.172"); // no newline
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ agent: "Claude Code", status: "running" });
    });

    it('emits "waiting" for "shift+tab to cycle"', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code starting up\n");
      cb.mockClear();
      det.feed("  shift+tab to cycle modes\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ agent: "Claude Code", status: "waiting" });
    });

    it('does NOT match "esc to interrupt" (in-flight hint, not idle)', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code starting up\n");
      cb.mockClear();
      det.feed("press esc to interrupt\n");
      expect(cb).not.toHaveBeenCalled();
    });

    it('Aider "Applied edit to" emits "complete"', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("aider v0.50.0\n");
      det.feed("Applied edit to src/foo.ts\n");
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ agent: "Aider", status: "complete" }));
    });
  });

  // ── M8: detector fixtures for Gemini / OpenCode / Aider TUI prompts ────────
  describe("M8 agent TUI fixtures", () => {
    it("Gemini CLI banner gates, and a boxed approval → awaiting_input", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("\x1b[2m Gemini CLI \x1b[0m\n");
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ agent: "Gemini CLI", status: "running" }));
      cb.mockClear();
      det.feed("│ Apply this change? │\n");
      expect(cb).toHaveBeenCalledWith(
        expect.objectContaining({ agent: "Gemini CLI", status: "awaiting_input" }),
      );
    });

    it("Gemini composer hint → waiting", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Gemini CLI\n");
      cb.mockClear();
      det.feed("  Type your message or @path/to/file\n");
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ agent: "Gemini CLI", status: "waiting" }));
    });

    it("OpenCode banner gates, and a boxed tool prompt → awaiting_input", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("opencode v0.3.1\n");
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ agent: "OpenCode", status: "running" }));
      cb.mockClear();
      det.feed("│ Allow this tool to run? │\n");
      expect(cb).toHaveBeenCalledWith(
        expect.objectContaining({ agent: "OpenCode", status: "awaiting_input" }),
      );
    });

    it("Aider file-add confirmation → awaiting_input", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("aider v0.60.0\n");
      cb.mockClear();
      det.feed("Add src/foo.ts to the chat? (Y)es/(N)o [Yes]:\n");
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ agent: "Aider", status: "awaiting_input" }));
    });

    it("does NOT gate OpenCode on the bare word in prose", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      // No version / banner / box → must not gate (false positives are worse).
      det.feed("I recommend trying opencode for this task\n");
      expect(cb).not.toHaveBeenCalled();
    });
  });

  describe("Claude approval prompts (box-drawing anchored)", () => {
    it('matches a boxed "Do you want to proceed?" as awaiting_input', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code\n");
      cb.mockClear();
      det.feed("│ Do you want to proceed? │\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ status: "awaiting_input" });
    });

    it("does NOT match a conversational mention of the prompt", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code\n");
      cb.mockClear();
      det.feed('If the CLI asks "Do you want to proceed?", choose no\n');
      expect(cb).not.toHaveBeenCalled();
    });

    it("matches an MCP tool approval with hyphenated namespaced tool", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code\n");
      cb.mockClear();
      det.feed("Allow tool use for mcp__context7__get-library-docs?\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ status: "awaiting_input", message: "Tool approval requested" });
    });
  });

  describe("Codex fixtures", () => {
    it("gates on the OpenAI Codex banner and emits running once", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("  OpenAI Codex (v0.20.0)\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ agent: "Codex", status: "running" });
    });

    it('matches a boxed "Allow command?" approval', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("OpenAI Codex\n");
      cb.mockClear();
      det.feed("╭─ Allow command? ─╮\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ agent: "Codex", status: "awaiting_input" });
    });
  });

  describe("Pi fixtures", () => {
    it("gates on a Pi banner and emits running once", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Pi coding agent v1.4\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ agent: "Pi", status: "running" });
    });

    it('emits waiting for an idle "pi>" prompt', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Pi coding agent v1.4\n");
      cb.mockClear();
      det.feed("pi>\n");
      expect(cb).toHaveBeenCalledTimes(1);
      expect(cb.mock.calls[0]![0]).toMatchObject({ agent: "Pi", status: "waiting" });
    });
  });

  describe("subscribe/unsubscribe lifecycle", () => {
    it("onEvent/onCritical return unsubscribe functions", () => {
      const det = new AgentDetector();
      expect(typeof det.onEvent(() => {})).toBe("function");
      expect(typeof det.onCritical(() => {})).toBe("function");
    });

    it("unsubscribe stops further events but leaves others intact", () => {
      const det = new AgentDetector();
      const a = vi.fn();
      const b = vi.fn();
      const unsubA = det.onEvent(a);
      det.onEvent(b);
      unsubA();
      det.feed("Claude Code\n");
      b.mockClear();
      det.feed("  shift+tab to cycle\n");
      expect(a).not.toHaveBeenCalled();
      expect(b).toHaveBeenCalledTimes(1);
    });
  });

  describe("emission dedup with cycle reset", () => {
    it("dedups consecutive identical matches", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code\n");
      cb.mockClear();
      det.feed("  shift+tab to cycle\n");
      det.feed("  shift+tab to cycle\n");
      expect(cb).toHaveBeenCalledTimes(1);
    });

    it("re-emits after resetEmissionState() (turn N+1)", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("Claude Code\n");
      cb.mockClear();
      det.feed("  shift+tab to cycle\n");
      expect(cb).toHaveBeenCalledTimes(1);
      det.resetEmissionState();
      det.feed("  shift+tab to cycle\n");
      expect(cb).toHaveBeenCalledTimes(2);
    });
  });

  describe("feed() line splitting", () => {
    it("splits on \\n, lone \\r, and keeps \\r\\n intact", () => {
      for (const sep of ["\n", "\r", "\r\n"]) {
        const det = new AgentDetector();
        const cb = vi.fn();
        det.onEvent(cb);
        det.feed(`Claude Code${sep}  shift+tab to cycle${sep}`);
        expect(cb).toHaveBeenCalledTimes(2);
      }
    });
  });

  describe("ANSI strip", () => {
    it("handles private-mode prefix sequences like \\x1b[?25h", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onEvent(cb);
      det.feed("\x1b[?25hClaude Code starting\n");
      cb.mockClear();
      det.feed("\x1b[?25l  shift+tab to cycle\n");
      expect(cb).toHaveBeenCalledTimes(1);
    });
  });

  describe("critical action detection", () => {
    it('fires onCritical for "rm -rf" with critical risk', () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onCritical(cb);
      det.feed("$ rm -rf /tmp/junk\n");
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ action: "rm -rf", riskLevel: "critical" }));
    });

    it("classifies DELETE FROM as review and DROP TABLE as critical", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onCritical(cb);
      det.feed("DELETE FROM users;\n");
      det.feed("DROP TABLE users;\n");
      expect(cb).toHaveBeenNthCalledWith(1, expect.objectContaining({ riskLevel: "review" }));
      expect(cb).toHaveBeenNthCalledWith(2, expect.objectContaining({ riskLevel: "critical" }));
    });

    it("detects git push --force", () => {
      const det = new AgentDetector();
      const cb = vi.fn();
      det.onCritical(cb);
      det.feed("git push --force origin main\n");
      expect(cb).toHaveBeenCalledWith(expect.objectContaining({ action: "git push --force" }));
    });
  });

  describe("getters", () => {
    it("getActiveAgents returns matched gates; getLastAgent tracks last emit", () => {
      const det = new AgentDetector();
      det.feed("Claude Code\n");
      det.feed("aider v0.50.0\n");
      expect(det.getActiveAgents().sort()).toEqual(["Aider", "Claude Code"].sort());
      expect(det.getLastAgent()).toBe("Aider");
    });

    it("getLastAgent is null before any event", () => {
      expect(new AgentDetector().getLastAgent()).toBeNull();
    });
  });
});
