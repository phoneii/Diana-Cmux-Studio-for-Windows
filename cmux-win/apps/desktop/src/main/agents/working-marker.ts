/**
 * "Is the agent actually working?" from the agent's own signals, not from
 * output volume. Opening an agent, scrolling its history, or a TUI repaint all
 * burst thousands of bytes, so throughput alone spins the sidebar falsely.
 *
 * Signals (verified against Claude Code 2.1.332's PTY output, 2026-11-27):
 *  1. Terminal title (OSC 0/2). Claude Code prefixes it with "◐"/"◑",
 *     alternating every 960 ms, only while a turn animates, and with "✳" when
 *     idle or waiting on a dialog. Width-independent, so it works in narrow
 *     split panes.
 *  2. "esc to interrupt" in the footer (Claude Code, Codex). A fallback for
 *     agents without the title signal; the footer is clipped in narrow panes.
 *     Claude renders spaces as cursor-forward (CSI n C), so those become
 *     spaces before matching, and a short tail joins phrases split across
 *     PTY chunks.
 *
 * The title is a state, not a heartbeat: inside cmux Studio Claude often sets
 * "◑ …" once and leaves it for the whole turn (seen live 2026-11-27: a pane
 * working for minutes kept one title), so "working" lasts until the title
 * changes to ✳ or to a non-agent title (the shell after the agent exits).
 * Only the footer fallback, which has no "stopped" counterpart, expires.
 */

export type WorkSignal = "working" | "idle" | null;

/** How long after the last footer repaint the agent still counts as working. */
export const WORKING_HOLD_MS = 4_000;

const TAIL_CHARS = 48;
const WORKING_PHRASE = /esc to interrupt/i;
// eslint-disable-next-line no-control-regex
const TITLE = /\x1b\][02];([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const TITLE_WORKING = /^[◐◑] /; // ◐ ◑
const TITLE_IDLE = /^✳ /; // ✳
// eslint-disable-next-line no-control-regex
const CURSOR_FORWARD = /\x1b\[(\d*)C/g;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

export class WorkingMarker {
  private tail = "";
  /** Last agent title state; null until one is seen, or after a non-agent title. */
  private titleState: "working" | "idle" | null = null;
  private footerAt = Number.NEGATIVE_INFINITY;

  /** Feed one PTY chunk; reports what (if anything) it says about work in progress. */
  feed(chunk: string, now = Date.now()): WorkSignal {
    let titleSignal: WorkSignal = null;
    let sawTitle = false;
    for (const match of chunk.matchAll(TITLE)) {
      const title = match[1] ?? "";
      sawTitle = true;
      if (TITLE_WORKING.test(title)) titleSignal = "working";
      else if (TITLE_IDLE.test(title)) titleSignal = "idle";
      else titleSignal = null;
    }
    if (sawTitle) {
      this.titleState = titleSignal;
      if (titleSignal !== null) this.footerAt = Number.NEGATIVE_INFINITY;
    }
    const text =
      this.tail +
      chunk.replace(CURSOR_FORWARD, (_m, n: string) => " ".repeat(Math.min(Number(n || 1), 8))).replace(ANSI, "");
    this.tail = text.slice(-TAIL_CHARS);
    if (titleSignal) return titleSignal; // the last title in the chunk wins
    if (this.titleState === null && WORKING_PHRASE.test(text)) {
      this.footerAt = now;
      return "working";
    }
    return null;
  }

  /** A launcher knows the agent just started working (teammate spawn): hold like the footer. */
  nudge(now = Date.now()): void {
    this.footerAt = now;
  }

  /** Is the agent working right now, from everything fed so far? */
  working(now = Date.now()): boolean {
    if (this.titleState !== null) return this.titleState === "working";
    return now - this.footerAt < WORKING_HOLD_MS;
  }

  /** Ms until `working()` can flip by itself (footer hold), or null if only new output can change it. */
  expiresIn(now = Date.now()): number | null {
    if (this.titleState !== null || !this.working(now)) return null;
    return Math.max(0, this.footerAt + WORKING_HOLD_MS - now);
  }
}
