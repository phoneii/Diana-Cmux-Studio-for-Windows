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
 * and has been idle for `idleMs`: text, wait for the echo, '\r', then one screen check that
 * presses '\r' once more only if the text is still sitting in the input box.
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
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface AiSendTiming {
  /** The owner's input must have been idle this long before an AI message goes in. */
  idleMs: number;
  /** How long to wait for the pane to echo the text before pressing Enter anyway. */
  echoMs: number;
  /** After the echo starts, wait until output has been quiet this long. */
  settleMs: number;
  /** Cap on the settle wait (a pane that never stops printing). */
  settleCapMs: number;
  /** After Enter, wait this long before looking at the screen once. */
  recheckMs: number;
  /** While messages wait, how often to check whether the owner is done. */
  pollMs: number;
  /** Pause between two queued messages to the same pane. */
  gapMs: number;
}

export const DEFAULT_TIMING: AiSendTiming = {
  idleMs: 5_000,
  echoMs: 400,
  settleMs: 150,
  settleCapMs: 1_500,
  recheckMs: 800,
  pollMs: 500,
  gapMs: 1_000,
};

export interface SubmitResult {
  /** true: delivered now; false: queued behind the owner's typing or earlier messages. */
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
  const inBox = squash(box.join(" "));
  if (inBox.length === 0) return false;
  if (inBox.includes("[Pasted text")) return true;
  const tail = squash(text).slice(-24);
  return tail.length > 0 && inBox.includes(tail);
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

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
   * Hand one AI message to a pane. Delivered right away (and awaited) when the owner is not
   * typing there and nothing else is waiting; otherwise queued and delivered in order later.
   */
  async submit(surfaceId: string, text: string): Promise<SubmitResult> {
    let q = this.queues.get(surfaceId);
    if (q === undefined) this.queues.set(surfaceId, (q = { items: [], running: false }));
    if (!q.running && q.items.length === 0 && this.ownerClear(surfaceId)) {
      q.running = true;
      try { await this.deliver(surfaceId, text); } finally { q.running = false; }
      if (q.items.length > 0) void this.drain(surfaceId);
      return { delivered: true, waiting: q.items.length };
    }
    q.items.push(text);
    this.d.setWaiting(surfaceId, q.items.length);
    if (!q.running) void this.drain(surfaceId);
    return { delivered: false, waiting: q.items.length };
  }

  /** Messages waiting for a pane (tests / identify). */
  waiting(surfaceId: string): number {
    return this.queues.get(surfaceId)?.items.length ?? 0;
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
        await this.deliver(surfaceId, text);
        if (q.items.length > 0) await this.sleep(this.t.gapMs);
      }
    } finally {
      q.running = false;
    }
  }

  /** Text, wait for the echo, Enter, then one look at the screen. */
  private async deliver(surfaceId: string, text: string): Promise<void> {
    const startedAt = this.now();
    let lastOutput = 0;
    const stop = this.d.tap(surfaceId, () => { lastOutput = this.now(); });
    try {
      const wroteAt = this.now();
      this.d.write(surfaceId, pasteForm(text));
      // Echo: first output after the write, or give up after echoMs.
      while (lastOutput < wroteAt && this.now() - wroteAt < this.t.echoMs) await this.sleep(25);
      // Settle: the target may still be taking a paste in; Enter during that is swallowed.
      const settleStart = this.now();
      while (lastOutput >= wroteAt && this.now() - lastOutput < this.t.settleMs &&
        this.now() - settleStart < this.t.settleCapMs) await this.sleep(25);
    } finally {
      stop();
    }
    this.d.write(surfaceId, "\r");
    await this.sleep(this.t.recheckMs);
    let screen: string | null = null;
    try { screen = await this.d.screen(surfaceId); } catch { /* no renderer: skip the check */ }
    // The owner started typing meanwhile: a second Enter would send their text. Leave it.
    const ownerTyped = this.d.input.idleFor(surfaceId) < this.now() - startedAt;
    if (screen !== null && !ownerTyped && stillInInput(screen, text)) this.d.write(surfaceId, "\r");
  }
}
