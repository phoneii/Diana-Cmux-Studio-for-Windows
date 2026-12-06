import { describe, expect, it } from "vitest";
import { AiSendQueue, OwnerInput, pasteForm, stillInInput, type AiSendTiming } from "../src/main/control/ai-send";

/** A fake clock: sleep advances time and yields one macrotask. */
function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    sleep: async (ms: number) => { now += ms; await new Promise((r) => setImmediate(r)); },
  };
}
type Clock = ReturnType<typeof clock>;

const T: AiSendTiming = {
  idleMs: 5_000, landCapMs: 20_000, landPollMs: 200, echoMs: 400, settleMs: 300, settleCapMs: 3_000,
  retryMs: [1_500, 3_000, 6_000, 10_000], pollMs: 500, gapMs: 1_000,
};

interface PaneOpts {
  /** The pane shows written text in its box only this long after the write (slow intake). */
  landAfterMs?: number;
  /** The pane ignores this many Enters that arrive after the text has landed. */
  swallowEnters?: number;
  /** No renderer can show the screen. */
  noScreen?: boolean;
}

/** A Claude-like pane: echoes input, shows an input box, Enter submits the box. */
function pane(c: Clock, opts: PaneOpts = {}) {
  const writes: Array<{ at: number; data: string }> = [];
  const taps = new Set<(chunk: string) => void>();
  let box = "";
  let landing: { text: string; at: number } | null = null;
  const submitted: string[] = [];
  let swallow = opts.swallowEnters ?? 0;
  const input = new OwnerInput(c.now);
  const waiting: number[] = [];
  const land = () => { if (landing && c.now() >= landing.at) { box += landing.text; landing = null; } };
  const deps = {
    write: (_id: string, data: string) => {
      writes.push({ at: c.now(), data });
      land();
      if (data === "\r") {
        if (landing !== null) return; // still taking the text in: the Enter is lost (owner repro)
        if (swallow > 0) { swallow--; return; }
        if (box.length > 0) { submitted.push(box); box = ""; }
        return;
      }
      landing = { text: data, at: c.now() + (opts.landAfterMs ?? 0) };
      land();
      for (const fn of taps) fn(data);
    },
    tap: (_id: string, fn: (chunk: string) => void) => { taps.add(fn); return () => taps.delete(fn); },
    screen: async () => {
      if (opts.noScreen) return null;
      land();
      return `> earlier message\n  answer\n╭──────╮\n│ > ${box} │\n╰──────╯\n  ? for shortcuts`;
    },
    alive: () => true,
    setWaiting: (_id: string, n: number) => { waiting.push(n); },
    input,
    now: c.now,
    sleep: c.sleep,
  };
  return {
    deps, input, waiting, submitted,
    get box() { return box; },
    data: () => writes.map((w) => w.data),
    writes,
    /** The owner types: our tracker sees the keys and the box gets them. */
    ownerTypes(data: string) {
      input.observe("surface:1", data);
      if (data === "\r") { if (box) submitted.push(box); box = ""; }
      else if (data === "\x15") box = "";
      else if (data === "\x7f") box = box.slice(0, -1);
      else box += data;
    },
  };
}

/** Run queued async work until the queue is idle (or a round cap). */
async function until(done: () => boolean, rounds = 5_000) {
  for (let i = 0; i < rounds && !done(); i++) await new Promise((r) => setImmediate(r));
}

describe("owner typing in a pane (2026-12-06)", () => {
  it("counts typed text as unsent and clears it on Enter, Ctrl+C, Ctrl+U and Esc Esc", () => {
    const input = new OwnerInput(clock().now);
    for (const clear of ["\r", "\x03", "\x15"]) {
      input.observe("s", "ab");
      expect(input.hasUnsent("s")).toBe(true);
      input.observe("s", clear);
      expect(input.hasUnsent("s")).toBe(false);
    }
    input.observe("s", "ab");
    input.observe("s", "\x1b");
    expect(input.hasUnsent("s")).toBe(true);
    input.observe("s", "\x1b");
    expect(input.hasUnsent("s")).toBe(false);
  });

  it("treats backspacing everything away as clear, and history recall as unsent", () => {
    const input = new OwnerInput(clock().now);
    input.observe("s", "hi");
    input.observe("s", "\x7f");
    input.observe("s", "\x7f");
    expect(input.hasUnsent("s")).toBe(false);
    input.observe("s", "\x1b[A"); // Up: Claude puts the last prompt back in the box
    input.observe("s", "\x7f");
    expect(input.hasUnsent("s")).toBe(true);
  });

  it("ignores terminal replies and focus reports (not the owner typing)", () => {
    const input = new OwnerInput(clock().now);
    input.observe("s", "\x1b[I");
    input.observe("s", "\x1b[12;40R");
    expect(input.hasUnsent("s")).toBe(false);
    expect(input.idleFor("s")).toBe(Infinity);
  });
});

describe("send --submit delivery", () => {
  it("arrives as one submitted message: text, then Enter, with no second Enter needed", async () => {
    const c = clock();
    const p = pane(c);
    const q = new AiSendQueue(p.deps, T);
    expect(await q.submit("surface:1", "please review the diff")).toEqual({ delivered: true, waiting: 0 });
    await until(() => q.idle("surface:1"));
    expect(p.data()).toEqual(["please review the diff", "\r"]);
    expect(p.submitted).toEqual(["please review the diff"]);
    expect(p.box).toBe("");
  });

  it("waits until a long message has fully landed before pressing Enter (owner repro: 600 chars, 4 of 9 panes)", async () => {
    const c = clock();
    const p = pane(c, { landAfterMs: 12_000 }); // Enters at 0.8 s and 3 s were lost
    const q = new AiSendQueue(p.deps, T);
    const long = "x".repeat(300) + " please check the drawing " + "y".repeat(270);
    await q.submit("surface:1", long);
    await until(() => q.idle("surface:1"));
    expect(p.submitted).toEqual([long]);
    const enter = p.writes.find((w) => w.data === "\r")!;
    expect(enter.at - p.writes[0]!.at).toBeGreaterThanOrEqual(12_000);
    expect(p.data().filter((d) => d === "\r")).toHaveLength(1);
  });

  it("presses Enter again, on a backoff, only while the text is still in the input box", async () => {
    const c = clock();
    const p = pane(c, { swallowEnters: 2 });
    const q = new AiSendQueue(p.deps, T);
    await q.submit("surface:1", "status please");
    await until(() => q.idle("surface:1"));
    expect(p.data()).toEqual(["status please", "\r", "\r", "\r"]);
    expect(p.submitted).toEqual(["status please"]);
  });

  it("without a screen, waits for the echo, presses Enter once and stops", async () => {
    const c = clock();
    const p = pane(c, { noScreen: true });
    const q = new AiSendQueue(p.deps, T);
    await q.submit("surface:1", "x");
    await until(() => q.idle("surface:1"));
    expect(p.data()).toEqual(["x", "\r"]);
  });

  it("sends multi-line text as one paste so its newlines do not submit early", () => {
    expect(pasteForm("one line")).toBe("one line");
    expect(pasteForm("a\r\nb")).toBe("\x1b[200~a\nb\x1b[201~");
  });

  it("never writes into a pane the owner is typing in; delivers after they send and go idle", async () => {
    const c = clock();
    const p = pane(c);
    const q = new AiSendQueue(p.deps, T);
    p.ownerTypes("half a thou");
    expect(await q.submit("surface:1", "AI message")).toEqual({ delivered: false, waiting: 1 });
    expect(p.waiting).toEqual([1]);
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
    expect(p.data()).toEqual([]); // nothing typed onto the owner's text
    expect(p.box).toBe("half a thou");

    p.ownerTypes("ght");
    p.ownerTypes("\r");
    await until(() => q.idle("surface:1"));
    expect(p.submitted).toEqual(["half a thought", "AI message"]);
    expect(p.data()).toEqual(["AI message", "\r"]);
    expect(p.waiting.at(-1)).toBe(0);
  });

  it("holds a message while the owner typed in the last few seconds, even with the box empty", async () => {
    const c = clock();
    const p = pane(c);
    const q = new AiSendQueue(p.deps, T);
    p.ownerTypes("x");
    p.ownerTypes("\x7f");
    expect((await q.submit("surface:1", "hello")).delivered).toBe(false);
    await until(() => q.idle("surface:1"));
    expect(p.submitted).toEqual(["hello"]);
  });

  it("delivers queued messages in order, one at a time", async () => {
    const c = clock();
    const p = pane(c, { landAfterMs: 1_000 });
    const q = new AiSendQueue(p.deps, T);
    p.ownerTypes("typing");
    await q.submit("surface:1", "first");
    await q.submit("surface:1", "second");
    expect(await q.submit("surface:1", "third")).toEqual({ delivered: false, waiting: 3 });
    p.ownerTypes("\x15"); // owner clears their text
    await until(() => q.idle("surface:1"));
    expect(p.submitted).toEqual(["first", "second", "third"]);
    expect(p.data()).toEqual(["first", "\r", "second", "\r", "third", "\r"]);
    expect(q.waiting("surface:1")).toBe(0);
  });

  it("does not press another Enter when the owner started typing during delivery", async () => {
    const c = clock();
    const p = pane(c, { swallowEnters: 1 });
    let calls = 0;
    const deps = { ...p.deps, screen: async () => { if (++calls === 2) p.ownerTypes("o"); return p.deps.screen(); } };
    const q = new AiSendQueue(deps, T);
    await q.submit("surface:1", "status please");
    await until(() => q.idle("surface:1"));
    expect(p.data()).toEqual(["status please", "\r"]);
  });
});

describe("reading Claude's input box", () => {
  it("looks only at the last prompt line, not submitted copies above it", () => {
    const screen = "> please review\n  ● Reviewing...\n╭───╮\n│ > │\n╰───╯";
    expect(stillInInput(screen, "please review")).toBe(false);
    expect(stillInInput("╭───╮\n│ > please review │\n╰───╯", "please review")).toBe(true);
    expect(stillInInput("────\n❯ [Pasted text #1 +3 lines]\n────", "a\nb\nc\nd")).toBe(true);
    expect(stillInInput("no prompt here", "x")).toBe(false);
  });

  it("finds a long message that wraps mid-word over several box lines", () => {
    const text = "please check the sign drawing for the second floor entrance tonight";
    const screen = "╭────────────────────╮\n│ > please check the sign dra │\n│ wing for the second floor e │\n│ ntrance tonight │\n╰────────────────────╯";
    expect(stillInInput(screen, text)).toBe(true);
  });

  it("does not take Claude's queue hint for the message", () => {
    expect(stillInInput("────\n❯ Press up to edit queued messages\n────", "status please")).toBe(false);
  });
});
