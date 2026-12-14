/**
 * Safe AI-to-pane messages (`cmux-win send --submit`), owner 2026-12-06.
 *
 * Two problems with an AI typing into another pane through plain `send`:
 *  1. the separate '\r' often landed while the target was still taking the text in, so the
 *     message sat unsent in the input box;
 *  2. when the owner was half-way typing in that pane, the AI's text went onto the end of the
 *     owner's and the Enter sent both.
 *
 * `OwnerInput` watches the owner's keystrokes (the renderer write path) and keeps, per pane,
 * a cheap "has unsent text" flag plus the time of the last key. `AiSendQueue` holds AI
 * messages per pane and delivers them one at a time, only when the owner's input is clear
 * and has been idle for `idleMs`: text, wait until the whole text shows in the input box
 * (a long message is taken in slowly), '\r', then look again a few times and press '\r'
 * again only while the text is still sitting there. Claude's own hints in the box (e.g.
 * "Press up to edit queued messages") are not the message and are not owner text: owner
 * typing is read from keystrokes, never from the screen.
 *
 * Plain `send` (raw keys) does not come through here.
 */

/** Paste start (xterm wraps pastes in bracketed-paste markers when the app asks for it). */
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** Keys that make the input non-empty without us being able to count characters. */
const HISTORY_KEYS = new Set(["\x1b[A", "\x1b[B", "\x1bOA", "\x1bOB"]);
/** "Unknown amount of text": only an explicit clear (Enter, Ctrl+C, Ctrl+U, Esc Esc) empties it. */
const UNKNOWN = Number.MAX_SAFE_INTEGER;

interface InputState {
  /** Rough count of characters the owner has typed and not yet sent (0 = clear). */
  pending: number;
  /** Last owner key that counts as typing (ms epoch); 0 = never. */
  lastKeyAt: number;
  /** The previous key was a lone Esc (Claude clears its input on Esc Esc). */
  lastWasEsc: boolean;
}

/**
 * Per-pane owner typing state. `observe` sits on the keystroke path, so it only does
 * string checks on the chunk and a map update: no IPC, no store, no timers.
 */
export class OwnerInput {
  private readonly panes = new Map<string, InputState>();

  constructor(private readonly now: () => number = Date.now) {}

  /** One chunk the owner's terminal sent to the pane (xterm onData). */
  observe(surfaceId: string, data: string): void {
    if (data.length === 0) return;
    let s = this.panes.get(surfaceId);
    if (s === undefined) this.panes.set(surfaceId, (s = { pending: 0, lastKeyAt: 0, lastWasEsc: false }));

    if (data.startsWith(PASTE_START)) {
      const body = data.slice(PASTE_START.length, data.endsWith(PASTE_END) ? -PASTE_END.length : undefined);
      this.typed(s, body.length > 0 ? body.length : 1);
      return;
    }
    if (data === "\x1b") {
      // Esc Esc clears Claude's input box; a single Esc only counts as a key.
      if (s.lastWasEsc) this.clear(s); else { s.lastKeyAt = this.now(); s.lastWasEsc = true; }
      return;
    }
    s.lastWasEsc = false;
    if (HISTORY_KEYS.has(data)) { this.typed(s, UNKNOWN); return; }
    // Other escape sequences: cursor keys, focus/mouse reports, terminal replies. They neither
    // add nor remove text, and replies are not the owner typing.
    if (data.startsWith("\x1b")) return;

    for (const ch of data) {
      if (ch === "\r" || ch === "\x03" || ch === "\x15") this.clear(s);
      else if (ch === "\x7f" || ch === "\b") {
        s.lastKeyAt = this.now();
        if (s.pending !== UNKNOWN) s.pending = Math.max(0, s.pending - 1);
      } else if (ch >= " ") this.typed(s, 1);
      else s.lastKeyAt = this.now(); // another control key (Tab, Ctrl+W...): typing, amount unknown
    }
  }

  /** Whether the owner has text in this pane's input that was not sent or cleared. */
  hasUnsent(surfaceId: string): boolean {
    return (this.panes.get(surfaceId)?.pending ?? 0) > 0;
  }

  /** Milliseconds since the owner last typed in this pane (Infinity: never). */
  idleFor(surfaceId: string): number {
    const at = this.panes.get(surfaceId)?.lastKeyAt ?? 0;
    return at === 0 ? Infinity : this.now() - at;
  }

  forget(surfaceId: string): void {
    this.panes.delete(surfaceId);
  }

  private typed(s: InputState, n: number): void {
    s.lastKeyAt = this.now();
    s.pending = s.pending === UNKNOWN || n === UNKNOWN ? UNKNOWN : s.pending + n;
  }

  private clear(s: InputState): void {
    s.lastKeyAt = this.now();
    s.pending = 0;
    s.lastWasEsc = false;
  }
}

export interface AiSendDeps {
  /** Write to the pane's PTY (the chunked SessionHost path). */
  write(surfaceId: string, data: string): void;
  /** Watch the pane's raw output until the returned stop() is called. */
  tap(surfaceId: string, fn: (chunk: string) => void): () => void;
  /** The pane's visible screen as plain text, or null when no renderer can say. */
  screen(surfaceId: string): Promise<string | null>;
  /** Whether the pane still has a live terminal. */
  alive(surfaceId: string): boolean;
  /** How many AI messages wait for this pane (0 clears the header badge). */
  setWaiting(surfaceId: string, count: number): void;
  input: OwnerInput;
  /** True while the pane cannot take a message yet (a sleeping pane waking up); may wake it. */
  hold?: (surfaceId: string) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface AiSendTiming {
  /** The owner's input must have been idle this long before an AI message goes in. */
  idleMs: number;
  /** Longest wait for the whole text to show in the input box (a long message is taken in slowly). */
  landCapMs: number;
  /** How often to look at the screen while the text is landing. */
  landPollMs: number;
  /** No screen to look at: how long to wait for the pane to echo before going on. */
  echoMs: number;
  /** Once the text is in, wait until output has been quiet this long before Enter. */
  settleMs: number;
  /** Cap on the settle wait (a pane that never stops printing). */
  settleCapMs: number;
  /** After Enter, look again after each of these waits; Enter again while the text is still in the box. */
  retryMs: readonly number[];
  /** While messages wait, how often to check whether the owner is done. */
  pollMs: number;
  /** Pause between two queued messages to the same pane. */
  gapMs: number;
}

export const DEFAULT_TIMING: AiSendTiming = {
  idleMs: 5_000,
  landCapMs: 20_000,
  landPollMs: 200,
  echoMs: 400,
  settleMs: 300,
  settleCapMs: 3_000,
  // Owner repro 2026-12-06: a ~600-char message ignored Enters at 0.8 s and 3 s, took one at ~15 s.
  retryMs: [1_500, 3_000, 6_000, 10_000],
  pollMs: 500,
  gapMs: 1_000,
};

export interface SubmitResult {
  /** true: going in now; false: queued behind the owner's typing or earlier messages. */
  delivered: boolean;
  /** Messages waiting for this pane after this call (0 when delivered now). */
  waiting: number;
}

interface PaneQueue {
  items: string[];
  running: boolean;
}

/** Text as the target should receive it: multi-line text goes in as one paste. */
export function pasteForm(text: string): string {
  const body = text.replace(/\r\n?/g, "\n");
  return body.includes("\n") ? `${PASTE_START}${body}${PASTE_END}` : body;
}

/**
 * Whether `text` still sits in the input box of `screen`: the last prompt line ("> ", "❯ ")
 * and the lines under it, up to the box's bottom rule, contain the end of the text (or
 * Claude's "[Pasted text" stand-in). Earlier, submitted copies above it don't count.
 */
export function stillInInput(screen: string, text: string): boolean {
  const lines = screen.split("\n").map((l) => l.replace(/\s+$/, ""));
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^[\s│|]*[>❯›]\s/.test(lines[i]!) || /^[\s│|]*[>❯›]$/.test(lines[i]!)) { start = i; break; }
  }
  if (start < 0) return false;
  const box: string[] = [];
  for (let i = start; i < lines.length; i++) {
    if (i > start && /^[\s╰╭─━└┌]*$/.test(lines[i]!) && /[─━]/.test(lines[i]!)) break;
    box.push(lines[i]!.replace(/^[\s│|]*(?:[>❯›]\s?)?/, "").replace(/[\s│|]+$/, ""));
  }
  // Compare without whitespace: a long message wraps over several box lines, mid-word.
  const inBox = bare(box.join(""));
  if (inBox.length === 0) return false;
  if (inBox.includes("[Pastedtext")) return true;
  const tail = bare(text).slice(-24);
  return tail.length > 0 && inBox.includes(tail);
}

const bare = (s: string) => s.replace(/\s+/g, "");

export class AiSendQueue {
  private readonly queues = new Map<string, PaneQueue>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private disposed = false;

  constructor(private readonly d: AiSendDeps, private readonly t: AiSendTiming = DEFAULT_TIMING) {
    this.now = d.now ?? Date.now;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * Hand one AI message to a pane. It starts going in right away when the owner is not typing
   * there and nothing else is waiting (`delivered: true`); otherwise it is queued and goes in,
   * in order, later. Either way this returns at once: a long message can take many seconds
   * to land, longer than a socket request may wait.
   */
  submit(surfaceId: string, text: string): Promise<SubmitResult> {
    let q = this.queues.get(surfaceId);
    if (q === undefined) this.queues.set(surfaceId, (q = { items: [], running: false }));
    const now = !q.running && q.items.length === 0 && this.ownerClear(surfaceId);
    q.items.push(text);
    const waiting = now ? 0 : q.items.length;
    if (!now) this.d.setWaiting(surfaceId, waiting);
    if (!q.running) void this.drain(surfaceId);
    return Promise.resolve({ delivered: now, waiting });
  }

  /** Messages for a pane not yet started (tests / identify). */
  waiting(surfaceId: string): number {
    return this.queues.get(surfaceId)?.items.length ?? 0;
  }

  /** Whether nothing is waiting or going in for this pane (tests). */
  idle(surfaceId: string): boolean {
    const q = this.queues.get(surfaceId);
    return q === undefined || (!q.running && q.items.length === 0);
  }

  /** Drop a closed pane's queue. */
  forget(surfaceId: string): void {
    this.queues.delete(surfaceId);
    this.d.input.forget(surfaceId);
    this.d.setWaiting(surfaceId, 0);
  }

  dispose(): void {
    this.disposed = true;
    this.queues.clear();
  }

  private ownerClear(surfaceId: string): boolean {
    if (this.d.hold?.(surfaceId)) return false;
    return !this.d.input.hasUnsent(surfaceId) && this.d.input.idleFor(surfaceId) >= this.t.idleMs;
  }

  private async drain(surfaceId: string): Promise<void> {
    const q = this.queues.get(surfaceId);
    if (q === undefined || q.running) return;
    q.running = true;
    try {
      while (!this.disposed && this.queues.get(surfaceId) === q && q.items.length > 0) {
        if (!this.d.alive(surfaceId)) { this.forget(surfaceId); return; }
        if (!this.ownerClear(surfaceId)) { await this.sleep(this.t.pollMs); continue; }
        const text = q.items.shift()!;
        this.d.setWaiting(surfaceId, q.items.length);
        try { await this.deliver(surfaceId, text); } catch { /* pane went away mid-message */ }
        if (q.items.length > 0) await this.sleep(this.t.gapMs);
      }
    } finally {
      q.running = false;
    }
  }

  private async screenOf(surfaceId: string): Promise<string | null> {
    try { return await this.d.screen(surfaceId); } catch { return null; }
  }

  /**
   * Text; wait until all of it shows in the input box (or, with no screen, for the echo);
   * wait for output to go quiet; Enter; then look again on the retry schedule and press
   * Enter again only while the text is still sitting in the box.
   */
  private async deliver(surfaceId: string, text: string): Promise<void> {
    const startedAt = this.now();
    const ownerTyped = () => this.d.input.idleFor(surfaceId) < this.now() - startedAt;
    let lastOutput = 0;
    const stop = this.d.tap(surfaceId, () => { lastOutput = this.now(); });
    try {
      const wroteAt = this.now();
      this.d.write(surfaceId, pasteForm(text));
      let screen = await this.screenOf(surfaceId);
      if (screen === null) {
        while (lastOutput < wroteAt && this.now() - wroteAt < this.t.echoMs) await this.sleep(25);
      } else {
        while (!stillInInput(screen, text) && this.now() - wroteAt < this.t.landCapMs) {
          await this.sleep(this.t.landPollMs);
          screen = (await this.screenOf(surfaceId)) ?? "";
        }
      }
      // Settle: the target may still be taking the text in; an Enter during that is swallowed.
      const settleStart = this.now();
      while (lastOutput >= wroteAt && this.now() - lastOutput < this.t.settleMs &&
        this.now() - settleStart < this.t.settleCapMs) await this.sleep(25);
    } finally {
      stop();
    }
    this.d.write(surfaceId, "\r");
    for (const wait of this.t.retryMs) {
      await this.sleep(wait);
      // The owner started typing meanwhile: another Enter would send their text. Leave it.
      if (ownerTyped() || !this.d.alive(surfaceId)) return;
      const screen = await this.screenOf(surfaceId);
      if (screen === null || !stillInInput(screen, text) || ownerTyped()) return;
      this.d.write(surfaceId, "\r");
    }
  }
}
