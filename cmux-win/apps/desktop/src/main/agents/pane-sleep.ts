/**
 * Pane sleep (owner 2026-12-14): a Claude pane left idle for `app.sleepIdleMinutes`
 * (default 30) ends its claude.exe to give the RAM back (~200-330 MB a pane). The pane
 * keeps its PowerShell and shows which section, pane and account it was, with the
 * resume line; Enter or a click types that line and the same chat comes back. Every
 * sleep is also added to `sleeping-panes.md` so the owner can find a chat outside the app.
 *
 * Exit follows limit failover: Ctrl+C so Claude restores the terminal itself, and
 * `taskkill /T /F` on claude.exe only (never the pane's shell) if it has not gone.
 */
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, statSync } from "node:fs";
import type { AgentStatus, PaneSleepInfo as SleepRecord } from "../../shared/ipc";
import { transcriptPath, type ChatBinding } from "./chat-binding";
import { accountDir, readTail } from "./limit-failover";

const EXIT_WAIT_MS = 20_000;
/** After the resumed Claude shows up, AI messages wait this long more for it to draw its input box. */
const WAKE_SETTLE_MS = 5_000;

/** What the sleep rule looks at for one pane. */
export interface PaneFacts {
  /** A Claude chat runs in the pane (claude.exe alive) and its transcript is on disk. */
  claude: boolean;
  /** The line that brings the chat back, or null when none can be made for this shell. */
  resumeLine: string | null;
  /** The status the sidebar shows (open questions and running subagents count). */
  status: AgentStatus | null;
  /** The pane finished work the owner has not looked at yet. */
  doneUnread: boolean;
  /** The focused pane of the active project. */
  focused: boolean;
  /** Text the owner typed and has not sent, or AI messages queued for the pane. */
  pendingInput: boolean;
  /** claude.exe has child processes (background shell, Monitor, MCP server, browser...). */
  hasChildren: boolean;
  /** The chat scheduled a timer (CronCreate / ScheduleWakeup) that has not fired. */
  timer: boolean;
  /** Time since the last transcript write or owner key. */
  idleMs: number;
}

/** Why the pane must stay awake, or null when it may sleep. `idleLimitMs` 0 = sleep is off. */
export function sleepBlocker(f: PaneFacts, idleLimitMs: number): string | null {
  if (idleLimitMs <= 0) return "off";
  if (!f.claude) return "not a Claude pane";
  if (!f.resumeLine) return "no resume line";
  if (f.status === "running" || f.status === "awaiting-input") return "busy";
  if (f.doneUnread) return "unread done";
  if (f.focused) return "focused";
  if (f.pendingInput) return "pending input";
  if (f.hasChildren) return "child processes";
  if (f.timer) return "timer";
  if (f.idleMs < idleLimitMs) return "recently active";
  return null;
}

/**
 * Whether the chat has a timer still to fire: a CronCreate without a later CronDelete,
 * or a ScheduleWakeup whose delay has not run out (and was not a stop).
 * shortcut: reads the transcript tail only, so a cron created long before it is missed; read the whole file if that bites.
 */
export function hasPendingTimer(tail: string, nowMs: number): boolean {
  let crons = 0;
  let wakeAt = 0;
  for (const line of tail.split("\n")) {
    if (!line.includes('"tool_use"')) continue;
    let entry: { timestamp?: unknown; message?: { content?: unknown } };
    try { entry = JSON.parse(line) as typeof entry; } catch { continue; } // partial first line
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content as Array<{ type?: unknown; name?: unknown; input?: Record<string, unknown> }>) {
      if (c?.type !== "tool_use") continue;
      if (c.name === "CronCreate") crons++;
      else if (c.name === "CronDelete") crons = Math.max(0, crons - 1);
      else if (c.name === "ScheduleWakeup") {
        const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
        const delay = typeof c.input?.delaySeconds === "number" ? c.input.delaySeconds : 3600;
        wakeAt = c.input?.stop === true ? 0 : Number.isFinite(at) ? at + delay * 1000 : Infinity;
      }
    }
  }
  return crons > 0 || wakeAt > nowMs;
}

/** What the renderer knows about a pane: focus, unread, names, the resume line for its shell. */
export interface PaneView {
  focused: boolean;
  doneUnread: boolean;
  section: string;
  pane: string;
  account: string | null;
  resumeLine: string | null;
}

export interface PaneSleepDeps {
  home: string;
  /** Idle minutes before a pane sleeps; 0 = never. */
  minutes(): number;
  surfaces(): string[];
  chatOf(surfaceId: string): ChatBinding | null;
  statusOf(surfaceId: string): AgentStatus | null;
  /** Owner typed text not sent yet, or AI messages are waiting for the pane. */
  pendingInput(surfaceId: string): boolean;
  /** ms since the owner last typed in the pane (Infinity: never). */
  ownerIdleMs(surfaceId: string): number;
  view(surfaceId: string): Promise<PaneView | null>;
  /** pid -> parent pid of every process. */
  parents(): Promise<Map<number, number>>;
  write(surfaceId: string, data: string): void;
  killTree(pid: number): Promise<void>;
  alive(pid: number): boolean;
  publish(surfaceId: string, record: SleepRecord | null): void;
  answerTrust(surfaceId: string): void;
  /** `sleeping-panes.md`: one table row per sleep. */
  logPath: string;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
const LOG_HEAD = "| เวลา | section | ช่อง | บัญชี | surface | คำสั่งเปิดแชตต่อ |\n|---|---|---|---|---|---|\n";

export class PaneSleep {
  private readonly sleeping = new Map<string, SleepRecord & { pid: number | undefined }>();
  /** Panes woken and not yet back: surface -> the old claude.exe pid, and when the new one was first seen. */
  private readonly woken = new Map<string, { pid: number | undefined; backAt: number | null }>();
  /** Panes whose Claude is being ended: keys typed meanwhile are held, not sent to the shell. */
  private readonly closing = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly d: PaneSleepDeps) {}

  private now(): number { return this.d.now?.() ?? Date.now(); }
  private sleep(ms: number): Promise<void> { return this.d.sleep?.(ms) ?? new Promise((r) => setTimeout(r, ms)); }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  isSleeping(surfaceId: string): boolean { return this.sleeping.has(surfaceId); }

  /** Bring the chat back: type its resume line. False when the pane is not sleeping. */
  wake(surfaceId: string): boolean {
    const r = this.sleeping.get(surfaceId);
    if (!r) return false;
    this.forget(surfaceId);
    this.woken.set(surfaceId, { pid: r.pid, backAt: null });
    this.d.write(surfaceId, `${r.resumeLine}\r`);
    this.d.answerTrust(surfaceId);
    return true;
  }

  /** The owner wants the shell instead: drop the sleep (the md log keeps the line). */
  forget(surfaceId: string): void {
    if (!this.sleeping.delete(surfaceId)) return;
    this.d.publish(surfaceId, null);
  }

  /**
   * Keystrokes from the owner's terminal. While the pane sleeps, Enter wakes it and
   * everything else is held back, so nothing is typed into the bare shell by mistake.
   */
  input(surfaceId: string, data: string): boolean {
    if (this.closing.has(surfaceId)) return true;
    if (!this.sleeping.has(surfaceId)) return false;
    if (data === "\r") this.wake(surfaceId);
    return true;
  }

  /** AI messages wait while a sleeping pane wakes up (wakes it first). */
  holdSend(surfaceId: string): boolean {
    if (this.wake(surfaceId)) return true;
    const w = this.woken.get(surfaceId);
    if (!w) return false;
    // Never released by time alone: a resume that stalls must not get the message typed into the shell.
    const chat = this.d.chatOf(surfaceId);
    if (chat?.pid === undefined || chat.pid === w.pid) return true;
    w.backAt ??= this.now();
    const status = this.d.statusOf(surfaceId);
    if (this.now() - w.backAt < WAKE_SETTLE_MS || status === "running" || status === "awaiting-input") return true;
    this.woken.delete(surfaceId);
    return false;
  }

  /** One pass over every pane. */
  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const surfaces = this.d.surfaces();
      // Closed panes, and panes where the owner started Claude again by hand, are awake.
      for (const [id, r] of this.sleeping) {
        const chat = this.d.chatOf(id);
        if (!surfaces.includes(id) || (chat?.pid !== undefined && chat.pid !== r.pid)) this.forget(id);
      }
      for (const id of this.woken.keys()) if (!surfaces.includes(id)) this.woken.delete(id);
      const limitMs = this.d.minutes() * 60_000;
      if (limitMs <= 0) return;
      let parents: Map<number, number> | null = null;
      for (const id of surfaces) {
        if (this.sleeping.has(id)) continue;
        const chat = this.d.chatOf(id);
        if (!chat?.pid || !this.d.alive(chat.pid)) continue;
        const file = transcriptPath(accountDir(chat.configDir, this.d.home), chat.sessionId, chat.cwd);
        const facts = this.cheapFacts(id, chat, file);
        // Cheap facts first; the rest only for a pane that could sleep on them.
        if (sleepBlocker({ ...facts, resumeLine: "?", doneUnread: false, focused: false, hasChildren: false, timer: false }, limitMs)) continue;
        let timer = true;
        try { timer = hasPendingTimer(readTail(file!), this.now()); } catch { /* unreadable: stay awake */ }
        if (timer) continue;
        parents ??= await this.d.parents();
        const pid = chat.pid;
        const hasChildren = parents.size === 0 || [...parents.values()].includes(pid);
        if (hasChildren) continue;
        const view = await this.d.view(id).catch(() => null);
        if (!view) continue;
        if (sleepBlocker({ ...facts, ...view, hasChildren, timer }, limitMs)) continue;
        await this.putToSleep(id, chat, view, limitMs);
      }
    } finally { this.checking = false; }
  }

  private cheapFacts(id: string, chat: ChatBinding, file: string | null): Omit<PaneFacts, "resumeLine" | "doneUnread" | "focused" | "hasChildren" | "timer"> {
    let wroteAt = 0;
    try { if (file) wroteAt = statSync(file).mtimeMs; } catch { /* gone: not a chat to resume */ }
    const lastActive = Math.max(wroteAt, chat.startedAt ?? 0);
    return {
      claude: file !== null && wroteAt > 0,
      status: this.d.statusOf(id),
      pendingInput: this.d.pendingInput(id),
      idleMs: Math.min(this.now() - lastActive, this.d.ownerIdleMs(id)),
    };
  }

  private async putToSleep(id: string, chat: ChatBinding, view: PaneView, limitMs: number): Promise<void> {
    const pid = chat.pid!;
    // Last look right before Ctrl+C: the owner may have started typing in the meantime.
    const again = this.d.chatOf(id);
    if (again?.pid !== pid || this.d.pendingInput(id) || this.d.ownerIdleMs(id) < limitMs) return;
    const status = this.d.statusOf(id);
    if (status === "running" || status === "awaiting-input") return;

    // Ctrl+C three times as limit failover does; a spare one only reaches the shell prompt.
    this.closing.add(id);
    try {
      for (let i = 0; i < 3; i++) { this.d.write(id, "\x03"); await this.sleep(400); }
      const deadline = this.now() + EXIT_WAIT_MS;
      while (this.d.alive(pid) && this.now() < deadline) await this.sleep(500);
      if (this.d.alive(pid)) await this.d.killTree(pid).catch(() => undefined);
      if (this.d.alive(pid)) return;
    } finally { this.closing.delete(id); }

    const record: SleepRecord = { at: this.now(), section: view.section, pane: view.pane, account: view.account, resumeLine: view.resumeLine!, chat: { sessionId: chat.sessionId, cwd: chat.cwd, configDir: chat.configDir } };
    this.sleeping.set(id, { ...record, pid });
    this.d.publish(id, record);
    this.log(id, record);
  }

  private log(id: string, r: SleepRecord): void {
    const time = new Date(r.at).toLocaleString("sv-SE").slice(0, 16);
    const row = `| ${time} | ${cell(r.section)} | ${cell(r.pane)} | ${cell(r.account ?? "-")} | ${id} | \`${cell(r.resumeLine)}\` |\n`;
    try { appendFileSync(this.d.logPath, (existsSync(this.d.logPath) ? "" : LOG_HEAD) + row); } catch { /* log is best effort */ }
  }
}

/** `taskkill /T /F` on one pid (claude.exe and its own children, never the pane's shell). */
export function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    execFile("taskkill", ["/T", "/F", "/PID", String(pid)], { windowsHide: true, timeout: 10_000 }, () => resolve());
  });
}
