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
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export interface ChatBinding {
  sessionId: string;
  /** Folder Claude was started in (resume looks up the chat by this project). */
  cwd: string;
  /** CLAUDE_CONFIG_DIR of the account, or null for the default `~/.claude`. */
  configDir: string | null;
}

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_PARENT_HOPS = 4;

/** Every Claude config dir on this machine: the default plus each `~/.claude-accounts/*`. */
export function claudeConfigDirs(home: string): Array<{ dir: string; configDir: string | null }> {
  const dirs: Array<{ dir: string; configDir: string | null }> = [{ dir: join(home, ".claude"), configDir: null }];
  const accounts = join(home, ".claude-accounts");
  try {
    for (const name of readdirSync(accounts)) dirs.push({ dir: join(accounts, name), configDir: join(accounts, name) });
  } catch { /* no extra accounts */ }
  return dirs;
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
        out.set(s.pid, { sessionId: s.sessionId, cwd: s.cwd, configDir });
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
      const sessions = readSessionFiles(claudeConfigDirs(this.home));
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
    if (!w || w.sessionId !== v.sessionId || w.cwd !== v.cwd || w.configDir !== v.configDir) return false;
  }
  return true;
}
