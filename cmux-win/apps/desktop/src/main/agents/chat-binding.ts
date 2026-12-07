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

/** pid → parent pid for every process (async; never blocks the main thread). */
export function readParents(): Promise<Map<number, number>> {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId),$($_.ParentProcessId)\" }"],
      { encoding: "utf8", timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        const out = new Map<number, number>();
        if (!error) {
          for (const line of stdout.split(/\r?\n/)) {
            const [pid, ppid] = line.split(",").map(Number);
            if (Number.isInteger(pid) && Number.isInteger(ppid)) out.set(pid!, ppid!);
          }
        }
        resolve(out);
      },
    );
  });
}

/**
 * Keeps `surface → chat` current. Session files are re-read every tick (cheap);
 * the process table is only re-read when the set of session pids changes.
 */
export class ChatBindingTracker {
  private bound = new Map<string, ChatBinding>();
  private parents = new Map<number, number>();
  private lastPids = "";
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly home: string,
    private readonly surfaceRoots: () => ReadonlyMap<string, number>,
    private readonly onChange: () => void,
    private readonly parentsOf: () => Promise<Map<number, number>> = readParents,
    /** Config folders of the Claude profiles in accounts.json (read every tick: profiles change). */
    private readonly profileDirs: () => readonly string[] = () => [],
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

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const sessions = readSessionFiles(claudeConfigDirs(this.home, this.profileDirs()));
      const pids = [...sessions.keys()].sort((a, b) => a - b).join(",");
      const roots = this.surfaceRoots();
      const rootsKey = [...roots].map(([s, p]) => `${s}:${p}`).sort().join(",");
      if (pids + "|" + rootsKey !== this.lastPids) {
        this.parents = await this.parentsOf();
        this.lastPids = pids + "|" + rootsKey;
      }
      const next = bindChats(sessions, this.parents, roots);
      if (!sameBindings(this.bound, next)) {
        this.bound = next;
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
