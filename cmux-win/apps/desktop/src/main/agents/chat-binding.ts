/**
 * Which Claude chat is open in each pane, so closing and reopening cmux Studio
 * brings every conversation back.
 *
 * Claude Code writes `<config dir>/sessions/<pid>.json` ({pid, sessionId, cwd})
 * for every running interactive session, in every account's config dir, and
 * updates it when the chat changes (/resume, /clear). Matching that pid to the
 * pane whose shell started it gives the pane's chat without hooks (none are
 * installed on this machine). Verified 2026-11-27: 13/13 panes resumed from
 * these files after a restart.
 */
import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export interface ChatBinding {
  sessionId: string;
  /** Folder Claude was started in (resume looks up the chat by this project). */
  cwd: string;
  /** CLAUDE_CONFIG_DIR of the account, or null for the default `~/.claude`. */
  configDir: string | null;
  /** The running claude.exe (gone once Claude exits). */
  pid?: number;
  /** When that claude.exe started (ms epoch), from its session file. */
  startedAt?: number;
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_PARENT_HOPS = 4;

/** Every Claude config dir on this machine: the default plus each `~/.claude-accounts/*`. */
export function claudeConfigDirs(home: string, profileDirs: readonly string[] = []): Array<{ dir: string; configDir: string | null }> {
  const dirs: Array<{ dir: string; configDir: string | null }> = [{ dir: join(home, ".claude"), configDir: null }];
  const accounts = join(home, ".claude-accounts");
  try {
    for (const name of readdirSync(accounts)) dirs.push({ dir: join(accounts, name), configDir: join(accounts, name) });
  } catch { /* no extra accounts */ }
  // A profile in accounts.json may keep its config anywhere (one points at the home folder
  // itself, 2026-12-06): without it here its panes get no chat and do not come back after a restart.
  const seen = new Set(dirs.map((d) => dirKey(d.dir)));
  for (const dir of profileDirs) {
    if (dir.trim().length === 0 || seen.has(dirKey(dir))) continue;
    seen.add(dirKey(dir));
    dirs.push({ dir, configDir: dir });
  }
  return dirs;
}

/** One key per folder however it is spelled (slashes, trailing slash, case on Windows). */
const dirKey = (p: string): string => resolve(p).replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();

/** Claude's project folder name for a cwd (`D:\a\.b_c` → `D--a--b-c`). */
const projectSlug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
const folderCache = new Map<string, string>();

/** `<config dir>/projects/<project>/<id>.jsonl` of a chat, or null before Claude writes it. */
export function transcriptPath(dir: string, sessionId: string, cwd: string): string | null {
  const projects = join(dir, "projects");
  const direct = join(projects, cwd.replace(/[^A-Za-z0-9]/g, "-"), `${sessionId}.jsonl`);
  if (existsSync(direct)) return direct;
  try {
    const project = readdirSync(projects).find((p) => existsSync(join(projects, p, `${sessionId}.jsonl`)));
    return project ? join(projects, project, `${sessionId}.jsonl`) : null;
  } catch { return null; }
}

/**
 * The folder `claude --resume <id>` must run in: the one whose project folder
 * holds the chat. The session file's cwd is where Claude was started, which is
 * wrong when a chat was resumed from another folder (seen 2026-11-30: pane
 * started in the home folder, chat saved under the workspace; resume there hit
 * the folder-trust prompt and "no conversation found").
 */
export function chatFolder(dir: string, sessionId: string, startCwd: string): string {
  const key = `${dir}|${sessionId}`;
  const cached = folderCache.get(key);
  if (cached) return cached;
  const file = transcriptPath(dir, sessionId, startCwd);
  if (!file) return startCwd; // chat not written yet: look again next tick
  const project = basename(dirname(file));
  if (project === startCwd.replace(/[^A-Za-z0-9]/g, "-")) { folderCache.set(key, startCwd); return startCwd; }
  let found = startCwd;
  if (projectSlug(startCwd) !== project.toLowerCase()) {
    // The chat records the folders it ran in; take the one that names its project folder.
    let head = "";
    try {
      const fd = openSync(file, "r");
      try { const buf = Buffer.alloc(1 << 20); head = buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, 0)); } finally { closeSync(fd); }
    } catch { /* unreadable: keep the start folder */ }
    for (const m of head.matchAll(/"cwd":("(?:[^"\\]|\\.)*")/g)) {
      let cwd: string;
      try { cwd = JSON.parse(m[1]!) as string; } catch { continue; }
      cwd = cwd.replace(/^\/([a-zA-Z])(?=\/|$)/, "$1:").replace(/\//g, "\\"); // Git Bash form /d/x
      if (projectSlug(cwd) === project.toLowerCase()) { found = cwd; break; }
    }
  }
  folderCache.set(key, found);
  return found;
}

/** pid → chat, from every account's live session files. */
export function readSessionFiles(dirs: ReadonlyArray<{ dir: string; configDir: string | null }>): Map<number, ChatBinding> {
  const out = new Map<number, ChatBinding>();
  for (const { dir, configDir } of dirs) {
    const sessions = join(dir, "sessions");
    if (!existsSync(sessions)) continue;
    let names: string[];
    try { names = readdirSync(sessions); } catch { continue; }
    for (const name of names) {
      if (!/^\d+\.json$/.test(name)) continue;
      try {
        const s = JSON.parse(readFileSync(join(sessions, name), "utf8")) as Record<string, unknown>;
        if (typeof s.pid !== "number" || typeof s.sessionId !== "string" || !SESSION_ID.test(s.sessionId) || typeof s.cwd !== "string") continue;
        if (s.kind !== undefined && s.kind !== "interactive") continue;
        const chat: ChatBinding = { sessionId: s.sessionId, cwd: chatFolder(dir, s.sessionId, s.cwd), configDir, pid: s.pid };
        if (typeof s.startedAt === "number") chat.startedAt = s.startedAt;
        out.set(s.pid, chat);
      } catch { /* half-written or foreign file */ }
    }
  }
  return out;
}

/** The pane whose shell is `pid` or one of its first few ancestors. */
export function surfaceForPid(pid: number, parentOf: ReadonlyMap<number, number>, rootToSurface: ReadonlyMap<number, string>): string | null {
  let current: number | undefined = pid;
  for (let hop = 0; hop <= MAX_PARENT_HOPS && current !== undefined; hop++) {
    const surface = rootToSurface.get(current);
    if (surface) return surface;
    current = parentOf.get(current);
  }
  return null;
}

/** Join session files to panes. A session whose process is gone (not in `parentOf`) is dropped. */
export function bindChats(
  sessions: ReadonlyMap<number, ChatBinding>,
  parentOf: ReadonlyMap<number, number>,
  surfaceRoots: ReadonlyMap<string, number>,
): Map<string, ChatBinding> {
  const rootToSurface = new Map<number, string>();
  for (const [surface, root] of surfaceRoots) rootToSurface.set(root, surface);
  const out = new Map<string, ChatBinding>();
  for (const [pid, chat] of sessions) {
    if (!parentOf.has(pid)) continue;
    const surface = surfaceForPid(pid, parentOf, rootToSurface);
    if (surface) out.set(surface, chat);
  }
  return out;
}

// ── Codex (owner 2026-12-24: Codex panes come back after a restart, like Claude ones) ──
// Codex keeps no per-process session file and every TUI talks to one shared app-server, so
// a pane's codex.exe is matched to the chat Codex wrote under `<CODEX_HOME>/sessions/Y/M/D/`:
// `resume <id>` on its command line, else the first new chat after it started.
// Kept out of ChatBinding: that one drives Claude-only sleep, failover and account moves.

/** The Codex chat open in a pane: enough for `codex resume <id>` in its folder and account. */
export interface CodexChat {
  sessionId: string;
  cwd: string;
  /** CODEX_HOME of the account, or null for the default `~/.codex`. */
  configDir: string | null;
}
interface CodexThread extends CodexChat { createdAt: number }
/** A running codex.exe: when it started and its command line. */
export interface CodexProc { pid: number; startedAt: number; args: string }

/** Every Codex home: `~/.codex` plus the folders of the Codex profiles in accounts.json. */
export function codexHomes(home: string, profileDirs: readonly string[] = []): Array<{ dir: string; configDir: string | null }> {
  const dirs: Array<{ dir: string; configDir: string | null }> = [{ dir: join(home, ".codex"), configDir: null }];
  const seen = new Set([dirKey(dirs[0]!.dir)]);
  for (const dir of profileDirs) {
    if (dir.trim().length === 0 || seen.has(dirKey(dir))) continue;
    seen.add(dirKey(dir));
    dirs.push({ dir, configDir: dir });
  }
  return dirs;
}

const rollouts = new Map<string, CodexThread | null>();

/** A rollout's chat, or null unless the terminal Codex wrote it as a top-level chat (not exec, VS Code, guardian or sub-agent). */
export function readRollout(file: string, configDir: string | null): CodexThread | null {
  if (rollouts.has(file)) return rollouts.get(file)!;
  let head = "";
  try {
    const fd = openSync(file, "r");
    try { const buf = Buffer.alloc(16_384); head = buf.toString("utf8", 0, readSync(fd, buf, 0, buf.length, 0)); } finally { closeSync(fd); }
  } catch { return null; }
  // session_meta lists id, timestamp, cwd and source before its long base_instructions.
  const id = /[{,]"id":"([^"]+)"/.exec(head)?.[1];
  const cwdJson = /"cwd":("(?:[^"\\]|\\.)*")/.exec(head)?.[1];
  const source = /"source":("[^"]*"|\{)/.exec(head)?.[1];
  const originator = /"originator":"([^"]*)"/.exec(head)?.[1];
  const createdAt = Date.parse(/"timestamp":"([^"]+)"/.exec(head)?.[1] ?? "");
  if (!head.includes('"type":"session_meta"') || !id || !cwdJson || !source || Number.isNaN(createdAt)) return null; // half-written: look again
  let thread: CodexThread | null = null;
  // A pane's own chat says originator codex-tui (its source reads "vscode": the TUI talks to the shared app-server).
  if (SESSION_ID.test(id) && originator === "codex-tui" && source !== "{") {
    try {
      const cwd = (JSON.parse(cwdJson) as string).replace(/^\\\\\?\\/, "");
      if (!/[\x00-\x1f]/.test(cwd)) thread = { sessionId: id, cwd, configDir, createdAt };
    } catch { /* bad cwd: not resumable */ }
  }
  rollouts.set(file, thread);
  return thread;
}

/** `<home>/sessions/YYYY/MM/DD` for a moment, in local time like Codex's own folders. */
function dayDir(dir: string, ms: number): string {
  const d = new Date(ms);
  return join(dir, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
}

/** Resumable Codex chats written on the local day of each moment or the day after (midnight). */
export function codexThreads(homes: ReadonlyArray<{ dir: string; configDir: string | null }>, moments: readonly number[]): CodexThread[] {
  const out: CodexThread[] = [];
  const seen = new Set<string>();
  for (const { dir, configDir } of homes) {
    for (const ms of moments.flatMap((m) => [m, m + 86_400_000])) {
      const day = dayDir(dir, ms);
      if (seen.has(day)) continue;
      seen.add(day);
      let names: string[];
      try { names = readdirSync(day); } catch { continue; }
      for (const name of names) {
        if (!/^rollout-.*\.jsonl$/.test(name)) continue;
        const thread = readRollout(join(day, name), configDir);
        if (thread) out.push(thread);
      }
    }
  }
  return out;
}

/** codex.exe's first argument and the one after it (`resume <id>`), past the quoted or bare program path. */
const SUBCOMMAND = /^\s*(?:"[^"]*"|\S+)\s+(\S+)(?:\s+(\S+))?/;
/** When a Codex chat was created: its id is a UUIDv7, whose first 48 bits are ms since 1970. */
const idTime = (id: string): number | null => (id[14] === "7" ? parseInt(id.replace(/-/g, "").slice(0, 12), 16) : null);

/** Join running codex.exe processes to panes and to their chats. */
export function bindCodexChats(
  procs: readonly CodexProc[],
  parents: ReadonlyMap<number, number>,
  surfaceRoots: ReadonlyMap<string, number>,
  homes: ReadonlyArray<{ dir: string; configDir: string | null }>,
): Map<string, CodexChat> {
  const rootToSurface = new Map<number, string>();
  for (const [surface, root] of surfaceRoots) rootToSurface.set(root, surface);
  const tuis: Array<{ surface: string; startedAt: number; resume: string | null }> = [];
  for (const p of procs) {
    const [, first, second] = SUBCOMMAND.exec(p.args) ?? [];
    if (first && /^(app-server|exec|e|mcp|mcp-server)$/.test(first)) continue; // not a chat in this pane
    const surface = surfaceForPid(p.pid, parents, rootToSurface);
    if (!surface) continue;
    // `resume` with no id (--last, the picker) names no chat we can tell: skip rather than guess.
    const resume = first === "resume" ? (second && SESSION_ID.test(second.toLowerCase()) ? second.toLowerCase() : "") : null;
    if (resume !== "") tuis.push({ surface, startedAt: p.startedAt, resume });
  }
  const threads = codexThreads(homes, tuis.map((t) => (t.resume ? idTime(t.resume) ?? t.startedAt : t.startedAt)));
  const out = new Map<string, CodexChat>();
  const bind = (surface: string, t: CodexThread): void => { out.set(surface, { sessionId: t.sessionId, cwd: t.cwd, configDir: t.configDir }); };
  for (const t of tuis) {
    const thread = t.resume ? threads.find((x) => x.sessionId === t.resume) : undefined;
    if (thread && !out.has(t.surface)) bind(t.surface, thread);
  }
  // shortcut: a chat switched inside Codex (/new, /resume picker) is missed until that codex.exe restarts; a Codex session-start hook would see it.
  // A new chat belongs to the pane whose codex started last before it, so an idle codex never takes a later pane's chat.
  const taken = new Set([...out.values()].map((c) => c.sessionId).concat(tuis.flatMap((t) => (t.resume ? [t.resume] : []))));
  const fresh = tuis.filter((t) => !t.resume);
  for (const thread of threads.filter((x) => !taken.has(x.sessionId)).sort((a, b) => a.createdAt - b.createdAt)) {
    const owner = fresh.filter((t) => !out.has(t.surface) && t.startedAt - 5_000 <= thread.createdAt).sort((a, b) => b.startedAt - a.startedAt)[0];
    if (owner) bind(owner.surface, thread);
  }
  return out;
}

/** The process table: pid → parent for every process, plus each codex.exe's start time and command line. */
export interface Processes { parents: Map<number, number>; codex: CodexProc[] }

/** Parse `pid,ppid` lines, or `pid,ppid,startedMs,commandLine` for codex.exe. */
export function parseProcesses(stdout: string): Processes {
  const out: Processes = { parents: new Map(), codex: [] };
  for (const line of stdout.split(/\r?\n/)) {
    const parts = line.split(",");
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid) || parts[1] === undefined || parts[1] === "") continue;
    out.parents.set(pid, ppid);
    const startedAt = Number(parts[2]);
    if (parts.length >= 4 && Number.isFinite(startedAt)) out.codex.push({ pid, startedAt, args: parts.slice(3).join(",") });
  }
  return out;
}

/** The process table (async; never blocks the main thread). Empty on failure. */
export function readProcesses(): Promise<Processes> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command",
        "Get-CimInstance Win32_Process | ForEach-Object { if ($_.Name -eq 'codex.exe') { \"$($_.ProcessId),$($_.ParentProcessId),$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()),$($_.CommandLine -replace '[\\r\\n]+', ' ')\" } else { \"$($_.ProcessId),$($_.ParentProcessId)\" } }"],
      { encoding: "utf8", timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => resolve(error ? { parents: new Map(), codex: [] } : parseProcesses(stdout)),
    );
  });
}

/** pid → parent pid for every process. */
export const readParents = (): Promise<Map<number, number>> => readProcesses().then((p) => p.parents);

/**
 * Keeps `surface → chat` current. Session files are re-read every tick (cheap);
 * the process table is only re-read when the set of session pids changes.
 */
export class ChatBindingTracker {
  private bound = new Map<string, ChatBinding>();
  private codexBound = new Map<string, CodexChat>();
  private procs: Processes = { parents: new Map(), codex: [] };
  private lastPids = "";
  private recheckAt = 0;
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly home: string,
    private readonly surfaceRoots: () => ReadonlyMap<string, number>,
    private readonly onChange: () => void,
    private readonly processesOf: () => Promise<Processes> = readProcesses,
    /** Config folders of the Claude profiles in accounts.json (read every tick: profiles change). */
    private readonly profileDirs: () => readonly string[] = () => [],
    /** CODEX_HOME folders of the Codex profiles in accounts.json. */
    private readonly codexDirs: () => readonly string[] = () => [],
    private readonly now: () => number = Date.now,
  ) {}

  start(intervalMs = 10_000): void {
    if (process.platform !== "win32" || this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get(surfaceId: string): ChatBinding | null {
    return this.bound.get(surfaceId) ?? null;
  }

  /** The Codex chat open in a pane (never part of `get`, which is Claude-only). */
  codex(surfaceId: string): CodexChat | null {
    return this.codexBound.get(surfaceId) ?? null;
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const sessions = readSessionFiles(claudeConfigDirs(this.home, this.profileDirs()));
      const homes = codexHomes(this.home, this.codexDirs());
      const now = this.now();
      const pids = [...sessions.keys()].sort((a, b) => a - b).join(",");
      const codexIds = codexThreads(homes, [now - 86_400_000]).map((t) => t.sessionId).sort().join(",");
      const roots = this.surfaceRoots();
      const rootsKey = [...roots].map(([s, p]) => `${s}:${p}`).sort().join(",");
      const key = pids + "|" + codexIds + "|" + rootsKey;
      // The process table is slow on a busy PC: read it when chats or panes change, then once
      // more 30 s later, since a restored pane types `codex resume` after its shell is up.
      if (key !== this.lastPids || (this.recheckAt > 0 && now >= this.recheckAt)) {
        this.recheckAt = key !== this.lastPids ? now + 30_000 : 0;
        this.lastPids = key;
        const procs = await this.processesOf();
        // A failed or timed-out read (busy PC) keeps the last table: dropping it would save every pane without its chat.
        if (procs.parents.size > 0) this.procs = procs;
        else this.recheckAt = now + 30_000;
      }
      const next = bindChats(sessions, this.procs.parents, roots);
      const alive = this.procs.codex.filter((p) => { try { process.kill(p.pid, 0); return true; } catch { return false; } });
      const nextCodex = bindCodexChats(alive, this.procs.parents, roots, homes);
      if (!sameBindings(this.bound, next) || !sameBindings(this.codexBound, nextCodex)) {
        this.bound = next;
        this.codexBound = nextCodex;
        this.onChange();
      }
    } finally {
      this.busy = false;
    }
  }
}

function sameBindings(a: ReadonlyMap<string, ChatBinding>, b: ReadonlyMap<string, ChatBinding>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const w = b.get(k);
    if (!w || w.sessionId !== v.sessionId || w.cwd !== v.cwd || w.configDir !== v.configDir || w.pid !== v.pid) return false;
  }
  return true;
}
