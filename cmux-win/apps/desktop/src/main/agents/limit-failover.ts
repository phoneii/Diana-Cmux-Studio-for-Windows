/**
 * Limit failover (owner 2026-12-03): when a pane's Claude account runs out of
 * its 5-hour or weekly limit, the app moves that chat to an account that still
 * has room, in the same pane, and tells it to carry on. If every account is
 * out, it waits and continues the chat by itself at the earliest reset.
 *
 * Detection reads the chat's own transcript, not the screen: Claude writes a
 * synthetic assistant entry with `"apiError":"usage_limit_reached"` and the
 * exact `resetsAt`. Screen text is quoted all the time by Claude panes and
 * redrawn on resume, so matching it would move healthy panes.
 */
import { appendFileSync, closeSync, cpSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AgentStatus } from "../../shared/ipc";
import type { DianaProfile, DianaUsage } from "../../shared/diana";
import { transcriptPath, type ChatBinding } from "./chat-binding";
import type { AccountMenuResult } from "./account-menu";
import { chooseAccount, delegateLaunchLine, findAccount, whenText, type AccountChoice } from "./delegate";

export const CONTINUE_PROMPT = "continue the task you were doing; the previous account ran out of limit";
export const MANUAL_CONTINUE_PROMPT = "continue the task you were doing";
const TAIL_BYTES = 64 * 1024;
const EXIT_WAIT_MS = 20_000;
const MAX_WAIT_STEP_MS = 30 * 60_000;
const NOTE_MS = 30 * 60_000;
const HANDLED_KEEP = 200;

export interface LimitHit {
  /** The transcript entry's uuid: one hit is acted on once, even after the chat is copied. */
  uuid: string;
  /** Epoch seconds when the limit resets. */
  resetsAt: number;
  kind: string;
}

/**
 * The limit hit the chat is stuck on: its last reply is Claude's "You've hit
 * your limit" and that limit has not reset yet. Anything the owner or a tool
 * wrote after it means the chat moved on.
 */
export function readLimitHit(tail: string, nowSec: number): LimitHit | null {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry: Record<string, unknown>;
    try { entry = JSON.parse(lines[i]!) as Record<string, unknown>; } catch { continue; } // partial first line
    if (entry.type === "user") return null;
    if (entry.type !== "assistant") continue;
    if (entry.apiError !== "usage_limit_reached" || typeof entry.uuid !== "string") return null;
    const quota = (entry.quotaLimits ?? (entry.apiErrorParams as Record<string, unknown> | undefined)?.rate_limit_info) as Record<string, unknown> | undefined;
    const resetsAt = typeof quota?.resetsAt === "number" ? quota.resetsAt : null;
    if (resetsAt === null || resetsAt <= nowSec) return null;
    return { uuid: entry.uuid, resetsAt, kind: typeof quota?.rateLimitType === "string" ? quota.rateLimitType : "limit" };
  }
  return null;
}

export function readTail(file: string): string {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(length);
    readSync(fd, buf, 0, length, size - length);
    return buf.toString("utf8");
  } finally { closeSync(fd); }
}

/** Account config dir as Claude uses it (null = `~/.claude`). */
export const accountDir = (configDir: string | null, home: string): string => configDir ?? join(home, ".claude");
const pathKey = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);
const accountKey = (configDir: string | null, home: string) => pathKey(accountDir(configDir, home));

/**
 * Copy the chat (and its `<id>/` folder of subagent and tool output, if any)
 * into the same project folder of the target account, replacing an older copy
 * left by an earlier move. Returns the new transcript path.
 */
export function copyChat(transcript: string, targetDir: string): string {
  const dest = join(targetDir, "projects", basename(dirname(transcript)), basename(transcript));
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(transcript, dest, { force: true });
  const extra = transcript.replace(/\.jsonl$/, "");
  if (existsSync(extra)) cpSync(extra, dest.replace(/\.jsonl$/, ""), { recursive: true, force: true });
  return dest;
}

export interface FailoverDeps {
  home: string;
  enabled(): boolean;
  surfaces(): string[];
  chatOf(surfaceId: string): ChatBinding | null;
  statusOf(surfaceId: string): AgentStatus | null;
  shellOf(surfaceId: string): string | undefined;
  write(surfaceId: string, data: string): void;
  setNote(surfaceId: string, note: string | null): void;
  profiles(): DianaProfile[];
  usage(profile: DianaProfile): Promise<DianaUsage | null>;
  present(surfaceId: string, profile: DianaProfile): void;
  answerTrust(surfaceId: string): void;
  /** Answer Claude's "This session belongs to another account" menu after a resume line (none = no menu). */
  answerAccount?(surfaceId: string): Promise<AccountMenuResult>;
  /** The owner has typed text in the pane that was not sent: a manual switch would lose it. */
  pendingInput?(surfaceId: string): boolean;
  alive(pid: number): boolean;
  /** Where moves are logged for the owner, and where handled hits are remembered. */
  logPath: string;
  handledPath: string;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

interface Waiting { timer: NodeJS.Timeout; sessionId: string; hit: LimitHit }

export class LimitFailover {
  private readonly busy = new Set<string>();
  private readonly waiting = new Map<string, Waiting>();
  private readonly seen = new Map<string, number>();
  private readonly noteTimers = new Map<string, NodeJS.Timeout>();
  private readonly handled: string[];
  /** Session id -> account dirs (lowercase) whose Claude offered only "Exit" for it: never tried again. */
  private readonly refused = new Map<string, Set<string>>();
  /** Account dir (lowercase) -> epoch s its own limit hit says it is out until. Beats lagging usage bars. */
  private readonly outUntil = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(private readonly d: FailoverDeps) {
    let saved: unknown = [];
    try { saved = JSON.parse(readFileSync(d.handledPath, "utf8")); } catch { /* first run */ }
    this.handled = Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string") : [];
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }
  private sleep(ms: number): Promise<void> { return this.d.sleep?.(ms) ?? new Promise((r) => setTimeout(r, ms)); }

  start(intervalMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.check(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const w of this.waiting.values()) clearTimeout(w.timer);
    this.waiting.clear();
    for (const t of this.noteTimers.values()) clearTimeout(t);
  }

  /** One pass over every pane with a Claude chat. */
  async check(): Promise<void> {
    if (this.checking || !this.d.enabled()) return;
    this.checking = true;
    try {
      for (const surfaceId of this.d.surfaces()) {
        if (this.busy.has(surfaceId) || this.waiting.has(surfaceId)) continue;
        const chat = this.d.chatOf(surfaceId);
        if (!chat) continue;
        const file = transcriptPath(accountDir(chat.configDir, this.d.home), chat.sessionId, chat.cwd);
        if (!file) continue;
        let mtime: number;
        try { mtime = statSync(file).mtimeMs; } catch { continue; }
        if (this.seen.get(file) === mtime) continue;
        const hit = readLimitHit(readTail(file), this.now() / 1000);
        if (hit && !this.handled.includes(hit.uuid)) {
          // A new hit is this account's own (a moved chat still ends with the old account's, already handled).
          this.outUntil.set(accountKey(chat.configDir, this.d.home), hit.resetsAt);
          // The limit entry ends the turn, so no tool is writing; still never cut into a running one.
          if (this.d.statusOf(surfaceId) === "running") continue;
          if (!/^(powershell|pwsh)$/.test(this.d.shellOf(surfaceId) ?? "")) continue;
          this.remember(hit.uuid);
          this.busy.add(surfaceId);
          try { await this.handle(surfaceId, chat, file, hit); } finally { this.busy.delete(surfaceId); }
        }
        this.seen.set(file, mtime);
      }
    } finally { this.checking = false; }
  }

  private remember(uuid: string): void {
    this.handled.push(uuid);
    this.handled.splice(0, Math.max(0, this.handled.length - HANDLED_KEEP));
    try { writeFileSync(this.d.handledPath, JSON.stringify(this.handled)); } catch { /* still deduped in memory */ }
  }

  private nameOf(configDir: string | null): string {
    const dir = accountDir(configDir, this.d.home);
    return this.d.profiles().find((p) => samePath(accountDir(p.configDir, this.d.home), dir))?.name ?? basename(dir);
  }

  /** The best other account, read from the same limit bars as `delegate`. */
  private async choose(chat: ChatBinding): Promise<AccountChoice | null> {
    const from = accountDir(chat.configDir, this.d.home);
    const refused = this.refused.get(chat.sessionId);
    const others = this.d.profiles().filter((p) => !samePath(accountDir(p.configDir, this.d.home), from) && !refused?.has(accountKey(p.configDir, this.d.home)));
    const nowSec = this.now() / 1000;
    const usage = await Promise.all(others.map((p): Promise<DianaUsage | null> => {
      // An account that hit its limit is out until its reset, whatever its (up to 5 min old) bars say.
      const until = this.outUntil.get(accountKey(p.configDir, this.d.home));
      if (until !== undefined && until > nowSec) {
        return Promise.resolve({ profileId: p.id, status: "available", source: "limit hit", message: "", checkedAt: this.now(), windows: [{ label: "5H", usedPercent: 100, resetsAt: until }] });
      }
      return this.d.usage(p).catch(() => null);
    }));
    return chooseAccount(others.map((profile, i) => ({ profile, usage: usage[i] ?? null })));
  }

  private async handle(surfaceId: string, chat: ChatBinding, file: string, hit: LimitHit): Promise<void> {
    const choice = await this.choose(chat);
    if (choice && !choice.full) await this.move(surfaceId, chat, file, choice, hit);
    else this.wait(surfaceId, chat, hit, choice);
  }

  private note(surfaceId: string, text: string | null, clearAfterMs: number | null): void {
    const old = this.noteTimers.get(surfaceId);
    if (old) clearTimeout(old);
    this.noteTimers.delete(surfaceId);
    this.d.setNote(surfaceId, text);
    if (text !== null && clearAfterMs !== null) this.noteTimers.set(surfaceId, setTimeout(() => this.note(surfaceId, null, null), clearAfterMs));
  }

  private log(surfaceId: string, from: string, to: string, reason: string): void {
    try { appendFileSync(this.d.logPath, `${new Date(this.now()).toISOString()}\t${surfaceId}\t${from}\t${to}\t${reason}\n`); } catch { /* log is best effort */ }
  }

  private async move(surfaceId: string, chat: ChatBinding, file: string, choice: AccountChoice, hit: LimitHit): Promise<void> {
    const from = this.nameOf(chat.configDir);
    const why = `${from} ${hit.kind === "seven_day" ? "weekly" : hit.kind === "five_hour" ? "5-hour" : ""} limit until ${whenText(hit.resetsAt)}; ${choice.reason}`;
    const result = await this.relaunch(surfaceId, chat, file, choice.profile, CONTINUE_PROMPT, `ย้ายไป ${choice.profile.name} · limit ${from} หมด`, why);
    // Stuck on the account menu: the pane is in an unknown state, so leave it to the owner (the note says so).
    if (result !== "moved" && result !== "stuck") this.wait(surfaceId, chat, hit, null);
  }

  /**
   * The one path that moves a chat to another account, for limit failover and
   * the owner's manual switch: copy the chat, leave Claude, resume it there.
   */
  private async relaunch(surfaceId: string, chat: ChatBinding, file: string, profile: DianaProfile, prompt: string, noteText: string, why: string): Promise<"moved" | "copy-failed" | "no-exit" | "refused" | "stuck"> {
    const from = this.nameOf(chat.configDir);
    const to = profile.name;
    try { copyChat(file, accountDir(profile.configDir, this.d.home)); }
    catch (error) { this.log(surfaceId, from, to, `copy failed, not moved: ${String(error)}`); return "copy-failed"; }

    // Leave Claude: Ctrl+C clears any typed text, the next two exit. The resume
    // line is typed only once claude.exe is gone, never into a live Claude (2026-11-30 bug).
    for (let i = 0; i < 3; i++) { this.d.write(surfaceId, "\x03"); await this.sleep(400); }
    const deadline = this.now() + EXIT_WAIT_MS;
    while (chat.pid !== undefined && this.d.alive(chat.pid) && this.now() < deadline) await this.sleep(500);
    if (chat.pid === undefined || this.d.alive(chat.pid)) {
      this.log(surfaceId, from, to, "Claude did not exit; not moved");
      return "no-exit";
    }
    await this.sleep(1_500); // let PowerShell draw its prompt
    this.d.write(surfaceId, delegateLaunchLine(profile, chat.cwd, prompt, chat.sessionId));
    this.d.answerTrust(surfaceId);
    const menu = this.d.answerAccount ? await this.d.answerAccount(surfaceId) : "none";
    if (menu === "stuck") {
      this.note(surfaceId, `ย้ายไป ${to} ค้างที่หน้าถามบัญชี · ดูหน้าจอช่องนี้`, null);
      this.log(surfaceId, from, to, "stuck on Claude's account menu; left for the owner");
      return "stuck";
    }
    if (menu === "no-copy") {
      // Claude offered only "Exit" and has exited: bring the chat back on its own account.
      this.refused.set(chat.sessionId, (this.refused.get(chat.sessionId) ?? new Set()).add(accountKey(profile.configDir, this.d.home)));
      const home = this.d.profiles().find((p) => samePath(accountDir(p.configDir, this.d.home), accountDir(chat.configDir, this.d.home)))
        ?? { id: from, name: from, provider: "claude" as const, configDir: chat.configDir };
      await this.sleep(1_500);
      this.d.write(surfaceId, delegateLaunchLine(home, chat.cwd, "", chat.sessionId));
      this.d.answerTrust(surfaceId);
      this.note(surfaceId, `ย้ายไม่ได้ · ${to} ไม่รับแชทนี้ · กลับมาใช้ ${from}`, NOTE_MS);
      this.log(surfaceId, from, to, "Claude offered only Exit for this chat on the new account; resumed on the old one");
      return "refused";
    }
    this.d.present(surfaceId, profile);
    this.note(surfaceId, noteText, NOTE_MS);
    this.log(surfaceId, from, to, why);
    return "moved";
  }

  /**
   * The owner picked another account in the pane header (or `cmux-win
   * switch-account`): move the chat there now, limit hit or not. Works with
   * auto failover switched off. Returns why it refused, or null once moved.
   */
  async switchTo(surfaceId: string, account: string): Promise<string | null> {
    const chat = this.d.chatOf(surfaceId);
    if (!chat || chat.pid === undefined) return "ไม่มีแชท Claude เปิดอยู่ในช่องนี้";
    const profile = findAccount(this.d.profiles(), account);
    if (!profile) return `ไม่พบบัญชี ${account}`;
    if (samePath(accountDir(profile.configDir, this.d.home), accountDir(chat.configDir, this.d.home))) return `ช่องนี้ใช้ ${profile.name} อยู่แล้ว`;
    if (this.busy.has(surfaceId)) return "กำลังย้ายแชทช่องนี้อยู่";
    if (this.d.statusOf(surfaceId) === "running") return "Claude กำลังทำงาน รอให้เสร็จก่อนแล้วค่อยสลับ";
    if (!/^(powershell|pwsh)$/.test(this.d.shellOf(surfaceId) ?? "")) return "สลับได้เฉพาะช่องที่เป็น PowerShell";
    if (this.d.pendingInput?.(surfaceId)) return "มีข้อความพิมพ์ค้างอยู่ ส่งหรือลบก่อนแล้วค่อยสลับ";
    const file = transcriptPath(accountDir(chat.configDir, this.d.home), chat.sessionId, chat.cwd);
    if (!file) return "หาไฟล์แชทไม่เจอ";

    let hit: LimitHit | null = null;
    try { hit = readLimitHit(readTail(file), this.now() / 1000); } catch { /* unreadable tail: plain switch */ }
    if (hit && !this.handled.includes(hit.uuid)) {
      // The copied chat ends with this hit: without this the next check blames the new account and moves it again.
      this.remember(hit.uuid);
      this.outUntil.set(accountKey(chat.configDir, this.d.home), hit.resetsAt);
    }
    const waiting = this.waiting.get(surfaceId);
    if (waiting) { clearTimeout(waiting.timer); this.waiting.delete(surfaceId); }

    this.busy.add(surfaceId);
    this.note(surfaceId, `กำลังย้ายไป ${profile.name}…`, null);
    try {
      // Stuck on a limit: ask it to carry on. Otherwise resume as it was and let the owner type.
      const result = await this.relaunch(surfaceId, chat, file, profile, hit ? MANUAL_CONTINUE_PROMPT : "", `สลับไป ${profile.name} แล้ว`, "switched by the owner");
      if (result === "moved") return null;
      if (result === "refused") return `${profile.name} ไม่รับแชทนี้ (Claude ให้เลือกแค่ปิด) กลับมาใช้บัญชีเดิมแล้ว`;
      if (result === "stuck") return "ค้างที่หน้าถามบัญชีของ Claude ดูหน้าจอช่องนี้";
      this.note(surfaceId, null, null);
      return result === "copy-failed" ? "คัดลอกแชทไม่สำเร็จ ยังไม่ได้ย้าย" : "Claude ไม่ยอมปิด ยังไม่ได้ย้าย";
    } finally { this.busy.delete(surfaceId); }
  }

  /**
   * No account has room: show when it continues, then at the earliest reset
   * either continue in place (its own account reset) or move (another freed up).
   * shortcut: the wait lives in memory; after an app restart the next check finds the same hit as handled and does not wait again.
   */
  private wait(surfaceId: string, chat: ChatBinding, hit: LimitHit, choice: AccountChoice | null): void {
    const at = Math.min(hit.resetsAt, choice?.freeAt ?? Infinity);
    this.note(surfaceId, `limit หมดทุกบัญชี · ทำต่อเองเวลา ${whenText(at)}`, null);
    const step = Math.min(Math.max(at * 1000 - this.now() + 60_000, 60_000), MAX_WAIT_STEP_MS);
    const timer = setTimeout(() => void this.recheck(surfaceId, chat, hit), step);
    this.waiting.set(surfaceId, { timer, sessionId: chat.sessionId, hit });
    this.log(surfaceId, this.nameOf(chat.configDir), "-", `every account is out; waiting until ${whenText(at)}`);
  }

  private async recheck(surfaceId: string, chat: ChatBinding, hit: LimitHit): Promise<void> {
    this.waiting.delete(surfaceId);
    const now = this.d.chatOf(surfaceId);
    const file = now ? transcriptPath(accountDir(now.configDir, this.d.home), now.sessionId, now.cwd) : null;
    let stillStuck = false;
    try { stillStuck = file !== null && readLimitHit(readTail(file), 0)?.uuid === hit.uuid; } catch { /* unreadable: treat as moved on */ }
    // Switched off, pane closed, or the owner already carried the chat on: nothing to do.
    if (!this.d.enabled() || !this.d.surfaces().includes(surfaceId) || !now || now.sessionId !== chat.sessionId || !file || !stillStuck) { this.note(surfaceId, null, null); return; }
    if (this.d.statusOf(surfaceId) === "running") { this.wait(surfaceId, chat, hit, null); return; }
    if (this.now() / 1000 >= hit.resetsAt) {
      this.d.write(surfaceId, CONTINUE_PROMPT);
      await this.sleep(800);
      this.d.write(surfaceId, "\r");
      this.note(surfaceId, "limit รีเซ็ตแล้ว · ทำต่อบนบัญชีเดิม", NOTE_MS);
      this.log(surfaceId, this.nameOf(chat.configDir), this.nameOf(chat.configDir), "limit reset; continued in place");
      return;
    }
    const choice = await this.choose(now);
    if (choice && !choice.full) {
      this.busy.add(surfaceId);
      try { await this.move(surfaceId, now, file, choice, hit); } finally { this.busy.delete(surfaceId); }
    } else this.wait(surfaceId, now, hit, choice);
  }
}
