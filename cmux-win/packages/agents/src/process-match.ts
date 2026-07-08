/**
 * Pure process→agent matcher. The process-scan half of cmux's dual detection
 * (hooks + output patterns + running process). Enumerating processes is an
 * app-side concern (Windows process APIs / `ps` in WSL); this module is the
 * allocation-light, side-effect-free matcher over the catalog's executables.
 */

import { AGENT_CATALOG, type AgentCatalogEntry, type PlatformKind } from "./catalog.js";

/** A running process identity as the app would supply it. */
export interface ProcessIdentity {
  /** Executable path or basename (e.g. `/usr/bin/claude`, `claude.exe`). */
  readonly exe: string;
  /** Full argv including argv[0], if available. */
  readonly argv?: readonly string[];
}

export interface ProcessMatch {
  readonly agentId: string;
  /** How the match was made. */
  readonly matchedOn: "exe" | "argv";
  /** The catalog basename that matched. */
  readonly matchedToken: string;
}

/** Runtimes that host an agent as an argument rather than being the agent. */
const RUNTIME_BASENAMES = new Set([
  "node",
  "node.exe",
  "bun",
  "bun.exe",
  "deno",
  "deno.exe",
  "npx",
  "npx.cmd",
  "bunx",
  "python",
  "python3",
  "python.exe",
  "sh",
  "bash",
  "zsh",
  "pwsh",
  "pwsh.exe",
  "powershell.exe",
  "cmd.exe",
  "wsl.exe",
  "env",
]);

/** Extracts the basename from a path in either separator convention. */
export function basename(p: string): string {
  const trimmed = p.trim().replace(/["']/g, "");
  const cut = trimmed.split(/[\\/]/).pop() ?? trimmed;
  return cut;
}

function normalizeForPlatform(name: string, platform: PlatformKind): string {
  // Windows process names are case-insensitive; POSIX are case-sensitive.
  return platform === "win" ? name.toLowerCase() : name;
}

function buildExecutableIndex(platform: PlatformKind): Map<string, AgentCatalogEntry> {
  const index = new Map<string, AgentCatalogEntry>();
  for (const entry of AGENT_CATALOG) {
    const names = platform === "win" ? entry.executables.win : entry.executables.posix;
    for (const name of names) {
      index.set(normalizeForPlatform(name, platform), entry);
    }
  }
  return index;
}

// Cache the per-platform index; the catalog is static.
const INDEX_CACHE = new Map<PlatformKind, Map<string, AgentCatalogEntry>>();
function executableIndex(platform: PlatformKind): Map<string, AgentCatalogEntry> {
  let idx = INDEX_CACHE.get(platform);
  if (!idx) {
    idx = buildExecutableIndex(platform);
    INDEX_CACHE.set(platform, idx);
  }
  return idx;
}

/**
 * Matches one process to a catalog agent, or null. Strategy:
 *  1. Match the executable basename directly against catalog executables.
 *  2. If the exe is a known runtime/shell (node, wsl.exe, pwsh, …), scan argv
 *     tokens' basenames for a catalog executable — covers `node .../claude`,
 *     `npx claude`, `wsl.exe -d Ubuntu claude`, and oh-my-* wrappers that
 *     re-exec the real binary.
 */
export function matchProcess(proc: ProcessIdentity, platform: PlatformKind): ProcessMatch | null {
  const index = executableIndex(platform);

  const exeBase = normalizeForPlatform(basename(proc.exe), platform);
  const direct = index.get(exeBase);
  if (direct) {
    return { agentId: direct.id, matchedOn: "exe", matchedToken: exeBase };
  }

  const argv = proc.argv;
  if (argv && argv.length > 1 && RUNTIME_BASENAMES.has(exeBase)) {
    // Skip argv[0] (the runtime itself); scan the rest for an agent token.
    for (let i = 1; i < argv.length; i++) {
      const token = argv[i];
      if (token === undefined) continue;
      if (token.startsWith("-")) continue; // flags, not the program
      const tokenBase = normalizeForPlatform(basename(token), platform);
      const hit = index.get(tokenBase);
      if (hit) {
        return { agentId: hit.id, matchedOn: "argv", matchedToken: tokenBase };
      }
      // Also try the token with common JS entrypoint stripped (claude.js).
      const noExt = tokenBase.replace(/\.(?:js|mjs|cjs)$/, "");
      if (noExt !== tokenBase) {
        const hit2 = index.get(noExt);
        if (hit2) {
          return { agentId: hit2.id, matchedOn: "argv", matchedToken: noExt };
        }
      }
    }
  }

  return null;
}

/** Matches a list of processes, returning the set of detected agent ids. */
export function matchProcesses(procs: readonly ProcessIdentity[], platform: PlatformKind): ProcessMatch[] {
  const out: ProcessMatch[] = [];
  for (const p of procs) {
    const m = matchProcess(p, platform);
    if (m) out.push(m);
  }
  return out;
}
