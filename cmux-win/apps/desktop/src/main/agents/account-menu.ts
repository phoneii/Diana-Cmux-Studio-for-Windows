/**
 * Claude Code (v2.1.346, seen 2026-12-19) stops a chat resumed on another
 * account at "This session belongs to another account" with the cursor on
 * "Exit Claude Code". "Copy to <email> and continue" makes a copy owned by the
 * new account (new session id), after a "Continue" / "Go Back" page that starts
 * on Go Back. Some chats get only "Exit Claude Code": those cannot move.
 *
 * The screen is read like `trustAnswer`: escape codes and all whitespace
 * removed, because the live stream draws with cursor moves, not newlines.
 */

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
const flat = (screen: string) => screen.replace(/\x1b\[(\d*)C/g, " ").replace(ANSI, "").replace(/\s+/g, "");
const UP = "\x1b[A";
const DOWN = "\x1b[B";

/** Keys that move the ❯ cursor from the picked option onto `target` (by on-screen order), then Enter. */
function pick(frame: string, options: RegExp[], target: number): string[] | null {
  const at = options.map((o) => frame.search(o));
  if (at[target]! < 0) return null;
  const cursor = frame.lastIndexOf("❯");
  if (cursor < 0) return null;
  const order = at.map((pos, i) => ({ pos, i })).filter((o) => o.pos >= 0).sort((a, b) => a.pos - b.pos);
  const selected = order.findIndex((o) => o.pos > cursor && o.pos - cursor <= 4); // "❯" then the label (maybe "1.")
  if (selected < 0) return null;
  const steps = order.findIndex((o) => o.i === target) - selected;
  return [...Array<string>(Math.abs(steps)).fill(steps > 0 ? DOWN : UP), "\r"];
}

export type AccountMenuStep =
  | { kind: "copy"; keys: string[] }
  | { kind: "exit-only"; keys: string[] }
  | { kind: "confirm"; keys: string[] }
  | { kind: "copied" }
  | { kind: "exited" };

/** What the screen asks right now, or null while it is not (yet) a whole menu. */
export function accountMenuStep(screen: string): AccountMenuStep | null {
  const text = flat(screen);
  if (text.includes("Copiedto")) return { kind: "copied" };
  if (text.includes("Resumethissessionwith")) return { kind: "exited" };
  const menu = text.lastIndexOf("Thissessionbelongstoanotheraccount");
  if (menu >= 0) {
    const frame = text.slice(menu);
    if (!/entertoconfirm/i.test(frame)) return null; // still drawing
    if (/Copyto.*?andcontinue/.test(frame)) {
      const keys = pick(frame, [/ExitClaudeCode/, /Changelogin/, /Copyto.*?andcontinue/], 2);
      return keys ? { kind: "copy", keys } : null;
    }
    const keys = pick(frame, [/ExitClaudeCode/], 0);
    return keys ? { kind: "exit-only", keys } : null;
  }
  // Page two: only acted on in a buffer that starts after "Copy" was picked.
  if (/GoBack/.test(text) && /Continue/.test(text)) {
    const keys = pick(text, [/Continue/, /GoBack/], 0);
    if (keys) return { kind: "confirm", keys };
    // Seen 19 Dec: stacked, ❯ on Go Back. Without a ❯ (a later layout) assume Go Back is picked, stacked or side by side.
    return { kind: "confirm", keys: text.search(/Continue/) < text.search(/GoBack/) ? [UP, "\x1b[D", "\r"] : [DOWN, "\x1b[C", "\r"] };
  }
  return null;
}

/** copied: on the new account; no-copy: Claude offered only Exit and has exited; none: no such menu; stuck: menu seen, never finished. */
export type AccountMenuResult = "copied" | "no-copy" | "none" | "stuck";

export interface AccountMenuTiming { menuWaitMs: number; doneWaitMs: number; keyDelayMs: number }
const TIMING: AccountMenuTiming = { menuWaitMs: 20_000, doneWaitMs: 45_000, keyDelayMs: 900 };

/**
 * Watch a pane right after a resume line was typed and answer the account
 * menu: copy the chat to the new account, or, when only Exit is offered, exit.
 */
export function watchAccountMenu(tap: (fn: (chunk: string) => void) => () => void, write: (data: string) => void, timing: AccountMenuTiming = TIMING): Promise<AccountMenuResult> {
  return new Promise((resolve) => {
    let screen = "";
    let phase: "menu" | "confirm" | "copying" | "exiting" | "sending" = "menu";
    let seen = false;
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = (result: AccountMenuResult) => {
      if (settled) return;
      settled = true;
      stop();
      timers.forEach(clearTimeout);
      resolve(result);
    };
    const send = (keys: string[], next: typeof phase) => {
      phase = "sending";
      // The menu takes keys only once drawn (same lesson as the trust prompt): wait, then space them.
      // The screen restarts at the last key, so the next page is read on its own.
      keys.forEach((key, i) => timers.push(setTimeout(() => {
        if (i === keys.length - 1) { screen = ""; phase = next; }
        write(key);
      }, timing.keyDelayMs + 400 * i)));
    };
    const stop = tap((chunk) => {
      if (settled) return;
      screen = (screen + chunk).slice(-8_000);
      if (phase === "sending") return;
      if (!seen && flat(screen).includes("belongstoanotheraccount")) seen = true;
      const step = accountMenuStep(screen);
      if (!step) return;
      if (phase === "menu" && step.kind === "copy") return send(step.keys, "confirm");
      if (phase === "menu" && step.kind === "exit-only") return send(step.keys, "exiting");
      if ((phase === "confirm" || phase === "copying") && step.kind === "copied") return finish("copied");
      if (phase === "confirm" && step.kind === "confirm") return send(step.keys, "copying");
      if (phase === "exiting" && step.kind === "exited") return finish("no-copy");
    });
    timers.push(setTimeout(() => { if (!seen) finish("none"); }, timing.menuWaitMs));
    timers.push(setTimeout(() => finish(seen ? "stuck" : "none"), timing.doneWaitMs));
  });
}
