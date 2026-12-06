import { describe, expect, it } from "vitest";
import { AiSendQueue, OwnerInput, pasteForm, stillInInput, type AiSendTiming } from "../src/main/control/ai-send";

/** A fake clock: sleep advances time instead of waiting. */
function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => { now += ms; },
    sleep: async (ms: number) => { now += ms; await new Promise((r) => setImmediate(r)); },
  };
}

const T: AiSendTiming = { idleMs: 5_000, echoMs: 400, settleMs: 150, settleCapMs: 1_500, recheckMs: 800, pollMs: 500, gapMs: 1_000 };

/** A pane that echoes what is written and shows a Claude-style input box. */
function pane(c: ReturnType<typeof clock>, opts: { echo?: boolean; swallowFirstEnter?: boolean } = {}) {
  const writes: string[] = [];
  const taps = new Set<(chunk: string) => void>();
  let box = "";
  let submitted: string[] = [];
  let enters = 0;
  const input = new OwnerInput(c.now);
  const waiting: number[] = [];
  const write = (_id: string, data: string) => {
    writes.push(data);
    if (data === "\r") {
      enters++;
      if (opts.swallowFirstEnter && enters === 1) return;
      if (box.length > 0) { submitted.push(box); box = ""; }
      return;
    }
    box += data;
    if (opts.echo !== false) for (const fn of taps) fn(data);
  };
  const deps = {
    write,
    tap: (_id: string, fn: (chunk: string) => void) => { taps.add(fn); return () => taps.delete(fn); },
    screen: async () => `> earlier message\n  answer\n╭────╮\n│ > ${box} │\n╰────╯\n  ? for shortcuts`,
    alive: () => true,
    setWaiting: (_id: string, n: number) => { waiting.push(n); },
    input,
    now: c.now,
    sleep: c.sleep,
  };
  return {
    writes, input, waiting, deps,
    get box() { return box; },
    get submitted() { return submitted; },
    /** The owner types into the pane: our tracker sees it and the pane's box gets it. */
    ownerTypes(data: string) { input.observe("surface:1", data); if (data === "\r") { if (box) submitted.push(box); box = ""; } else if (data === "\x15") box = ""; else if (data === "\x7f") box = box.slice(0, -1); else box += data; },
    reset() { submitted = []; },
  };
}

/** Let queued async work run, advancing the fake clock as it sleeps. */
async function settle(c: ReturnType<typeof clock>, rounds = 400) {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
  void c;
}

describe("owner typing in a pane (2026-12-06)", () => {
  it("counts typed text as unsent and clears it on Enter, Ctrl+C, Ctrl+U and Esc Esc", () => {
    const c = clock();
    const input = new OwnerInput(c.now);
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
    const c = clock();
    const input = new OwnerInput(c.now);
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
    const r = await q.submit("surface:1", "please review the diff");
    expect(r).toEqual({ delivered: true, waiting: 0 });
    expect(p.writes).toEqual(["please review the diff", "\r"]);
    expect(p.submitted).toEqual(["please review the diff"]);
    expect(p.box).toBe("");
  });

  it("presses Enter once more only when the text is still in the input box", async () => {
    const c = clock();
    const p = pane(c, { swallowFirstEnter: true });
    const q = new AiSendQueue(p.deps, T);
    await q.submit("surface:1", "status please");
    expect(p.writes).toEqual(["status please", "\r", "\r"]);
    expect(p.submitted).toEqual(["status please"]);
  });

  it("waits for the echo and the paste to settle before pressing Enter", async () => {
    const c = clock();
    const p = pane(c, { echo: false });
    const q = new AiSendQueue(p.deps, T);
    const before = c.now();
    await q.submit("surface:1", "x");
    // No echo at all: Enter goes after echoMs, not straight away.
    expect(c.now() - before).toBeGreaterThanOrEqual(T.echoMs);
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
    const r = await q.submit("surface:1", "AI message");
    expect(r).toEqual({ delivered: false, waiting: 1 });
    expect(p.waiting).toEqual([1]);
    await settle(c, 50);
    expect(p.writes).toEqual([]); // nothing typed onto the owner's text
    expect(p.box).toBe("half a thou");

    p.ownerTypes("ght");
    p.ownerTypes("\r");
    expect(p.submitted).toEqual(["half a thought"]);
    await settle(c);
    expect(p.submitted).toEqual(["half a thought", "AI message"]);
    expect(p.writes).toEqual(["AI message", "\r"]);
    expect(p.waiting.at(-1)).toBe(0);
  });

  it("holds a message while the owner typed in the last few seconds, even with the box empty", async () => {
    const c = clock();
    const p = pane(c);
    const q = new AiSendQueue(p.deps, T);
    p.ownerTypes("x");
    p.ownerTypes("\x7f");
    const r = await q.submit("surface:1", "hello");
    expect(r.delivered).toBe(false);
    await settle(c);
    expect(p.submitted).toEqual(["hello"]);
  });

  it("delivers queued messages in order, one at a time", async () => {
    const c = clock();
    const p = pane(c);
    const q = new AiSendQueue(p.deps, T);
    p.ownerTypes("typing");
    await q.submit("surface:1", "first");
    await q.submit("surface:1", "second");
    const third = await q.submit("surface:1", "third");
    expect(third).toEqual({ delivered: false, waiting: 3 });
    p.ownerTypes("\x15"); // owner clears their text
    await settle(c, 1200);
    expect(p.submitted).toEqual(["first", "second", "third"]);
    expect(p.writes).toEqual(["first", "\r", "second", "\r", "third", "\r"]);
    expect(q.waiting("surface:1")).toBe(0);
  });

  it("does not press a second Enter when the owner started typing during delivery", async () => {
    const c = clock();
    const p = pane(c, { swallowFirstEnter: true });
    const deps = { ...p.deps, screen: async () => { p.ownerTypes("o"); return `│ > status please o │`; } };
    const q = new AiSendQueue(deps, T);
    await q.submit("surface:1", "status please");
    expect(p.writes).toEqual(["status please", "\r"]);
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
});
