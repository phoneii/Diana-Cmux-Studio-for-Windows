import { describe, expect, it } from "vitest";
import { WorkingMarker } from "../src/main/agents/working-marker";

// Byte shapes below are copied from a real Claude Code 2.1.332 PTY capture.
const title = (t: string) => `\x1b]0;${t}\x07`;

describe("WorkingMarker", () => {
  it("ignores opening, history scrolling and repaint bursts", () => {
    const marker = new WorkingMarker();
    const history = "\x1b[38;5;246m> fix the build\x1b[0m\r\n".repeat(400);
    const footer = "\x1b[30;19H(shift+tab\x1b[1Cto\x1b[1Ccycle)\x1b[27;3H";
    expect(marker.feed(history)).toBeNull();
    expect(marker.feed(footer)).toBeNull();
  });

  it("reads Claude's title: ◐/◑ is working, ✳ is idle (any pane width)", () => {
    const marker = new WorkingMarker();
    expect(marker.feed(`\x1b[?1049h${title("✳ Claude Code")}\x1b[2J`)).toBe("idle");
    expect(marker.feed(title("◐ Counting from 1 to 40"))).toBe("working");
    expect(marker.feed(`${title("◑ Counting from 1 to 40")}\x1b[24;1H·`)).toBe("working");
    expect(marker.feed(title("✳ Counting from 1 to 40"))).toBe("idle");
    expect(marker.feed(title("C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"))).toBeNull();
  });

  it("uses the last title in a chunk", () => {
    expect(new WorkingMarker().feed(title("◐ x") + title("✳ x"))).toBe("idle");
  });

  it("falls back to the footer phrase, with cursor-forward as spaces", () => {
    expect(new WorkingMarker().feed("\x1b[24;1H·\x1b[1Cesc\x1b[1Cto\x1b[1Cinterrupt")).toBe("working");
    expect(new WorkingMarker().feed("\x1b[1m• Working\x1b[0m (5s • \x1b[2mEsc to interrupt\x1b[0m)")).toBe("working");
  });

  it("matches a footer phrase split across PTY chunks", () => {
    const marker = new WorkingMarker();
    expect(marker.feed("(3s · esc\x1b[1Cto inter")).toBeNull();
    expect(marker.feed("\x1b[0mrupt)")).toBe("working");
  });
});

describe("WorkingMarker state", () => {
  it("treats the title as a state: one ◑ keeps working until ✳ or a shell title", () => {
    const marker = new WorkingMarker();
    marker.feed(title("◑ Fix the build"), 0);
    marker.feed("\x1b[24;1H✻\x1b[1CThinking…", 60_000);
    expect(marker.working(120_000)).toBe(true);
    expect(marker.expiresIn(120_000)).toBeNull();
    marker.feed(title("✳ Fix the build"), 121_000);
    expect(marker.working(121_000)).toBe(false);
    marker.feed(title("◐ Next"), 122_000);
    marker.feed(title("C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe"), 123_000);
    expect(marker.working(123_000)).toBe(false);
  });

  it("ignores the footer once the agent reports state by title", () => {
    const marker = new WorkingMarker();
    marker.feed(title("✳ Claude Code"), 0);
    expect(marker.feed("esc\x1b[1Cto\x1b[1Cinterrupt", 1)).toBeNull();
    expect(marker.working(2)).toBe(false);
  });

  it("footer-only working expires after the hold", () => {
    const marker = new WorkingMarker();
    marker.feed("Esc to interrupt", 1_000);
    expect(marker.working(4_999)).toBe(true);
    expect(marker.expiresIn(2_000)).toBe(3_000);
    expect(marker.working(5_000)).toBe(false);
  });
});
