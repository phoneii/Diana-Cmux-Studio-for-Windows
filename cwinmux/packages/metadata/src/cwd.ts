/**
 * Per-surface current-working-directory tracking.
 *
 * Two independent sources feed this, in preference order:
 *
 *   1. **In-band OSC hints**, parsed straight out of PTY output as it streams
 *      by — no polling needed, and (per `WIRING.md`) works identically for a
 *      native Windows shell or a shell running inside WSL, because the
 *      escape sequence is emitted by the shell itself, not by the Windows
 *      host. Two forms are recognized:
 *        - **OSC 7** (`ESC ] 7 ; file://<host>/<path> (BEL|ST)`) — the
 *          de-facto standard (iTerm2, VS Code, Windows Terminal, most shell
 *          "OSC 7" snippets) that cmux-win's own `packages/shell-integration`
 *          does **not yet emit** (checked: `PWSH_INIT` / `BASH_INIT` /
 *          `ZSH_RC` in that package only emit OSC 133 prompt marks). This
 *          package ships the parser; wiring shell-integration to emit OSC 7
 *          is out of this package's scope (`packages/shell-integration/**`
 *          is owned by its own workstream) — see `WIRING.md` for the exact
 *          snippet to add there.
 *        - **OSC 9;9** (`ESC ] 9 ; 9 ; <path> (BEL|ST)`) — the ConEmu /
 *          Windows Terminal "set current directory" extension, useful as a
 *          fallback on native Windows shells that already emit it
 *          out-of-the-box (some PowerShell profiles, Clink for cmd.exe).
 *   2. **`/proc/<pid>/cwd` polling** (Linux only — implemented and tested
 *      against this sandbox's own `/proc/self/cwd`) as a fallback for shells
 *      that never emit either OSC form. There is no equivalently cheap
 *      Windows API (see `pollWindowsCwd` below); `MetadataHub` should treat
 *      OSC hints as authoritative on Windows and only use this poller when
 *      running inside a WSL distro's Linux kernel.
 *
 * Kept pure/testable: `OscCwdParser` and the URL/quote decoding helpers touch
 * no I/O at all; only `pollProcCwd` touches the filesystem, and it does so
 * through an injectable `ProcCwdReader`.
 */

import * as fsPromises from "node:fs/promises";

export type CwdSource = "osc7" | "osc9" | "proc";

export interface CwdSnapshot {
  cwd: string;
  source: CwdSource;
  /** Hostname reported by an OSC 7 URL's authority; `null` for osc9/proc, or when the authority was empty/"localhost". */
  host: string | null;
}

// ---------------------------------------------------------------------------
// Pure OSC 7 / OSC 9;9 parsing
// ---------------------------------------------------------------------------

const OSC_SEQUENCE = /\x1b\](\d+);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/** Percent-decode a URL path component, tolerating malformed escapes. */
export function decodePercentEncoding(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Parse a `file://` URL as emitted by OSC 7. Handles an empty or
 * `localhost` authority (`file:///path` / `file://localhost/path`), a real
 * hostname authority (`file://my-host/path`, common on WSL where the shell
 * reports the distro/hostname), and the Windows drive-letter form
 * (`file:///C:/Users/x` — RFC 8089's leading slash before the drive letter is
 * stripped so the returned path is a native-looking `C:/Users/x`).
 */
export function parseFileUrl(raw: string): { host: string | null; path: string } | null {
  const match = /^file:\/\/([^/]*)(\/.*)$/.exec(raw.trim());
  if (!match) return null;
  const hostRaw = match[1] ?? "";
  const rawPath = match[2] ?? "";
  let path = decodePercentEncoding(rawPath);
  if (/^\/[a-zA-Z]:(\/|$)/.test(path)) {
    path = path.slice(1);
  }
  const host = hostRaw.length === 0 || hostRaw.toLowerCase() === "localhost" ? null : hostRaw;
  return { host, path };
}

function stripSurroundingQuotes(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    return s.slice(1, -1);
  }
  return s;
}

function decodeOscPayload(command: string, payload: string): CwdSnapshot | null {
  if (command === "7") {
    const parsed = parseFileUrl(payload);
    if (!parsed || parsed.path.length === 0) return null;
    return { cwd: parsed.path, source: "osc7", host: parsed.host };
  }
  if (command === "9" && payload.startsWith("9;")) {
    const cwd = stripSurroundingQuotes(payload.slice(2).trim());
    if (!cwd) return null;
    return { cwd, source: "osc9", host: null };
  }
  return null;
}

export interface OscCwdParserOptions {
  /** Cap on retained unterminated-escape tail bytes. Default 4096. */
  maxBufferedBytes?: number;
}

/**
 * Stateful, per-surface OSC 7 / OSC 9;9 scanner. PTY output arrives in
 * arbitrary chunks, so an escape sequence can be split across two `push()`
 * calls; this buffers any trailing partial escape (bounded by
 * `maxBufferedBytes`) and prepends it to the next chunk.
 */
export class OscCwdParser {
  private buffer = "";
  private readonly maxBufferedBytes: number;

  constructor(options: OscCwdParserOptions = {}) {
    this.maxBufferedBytes = options.maxBufferedBytes ?? 4096;
  }

  /** Feed a chunk of raw PTY output. Returns every hint found, in order. */
  push(chunk: string): CwdSnapshot[] {
    this.buffer += chunk;
    const hints: CwdSnapshot[] = [];

    OSC_SEQUENCE.lastIndex = 0;
    let match: RegExpExecArray | null;
    let consumedEnd = 0;
    while ((match = OSC_SEQUENCE.exec(this.buffer)) !== null) {
      consumedEnd = OSC_SEQUENCE.lastIndex;
      const command = match[1];
      const payload = match[2];
      if (command !== undefined && payload !== undefined) {
        const hint = decodeOscPayload(command, payload);
        if (hint) hints.push(hint);
      }
    }

    const tail = this.buffer.slice(consumedEnd);
    const partialStart = tail.lastIndexOf("\x1b");
    this.buffer = partialStart === -1 ? "" : tail.slice(partialStart, partialStart + this.maxBufferedBytes);

    return hints;
  }

  reset(): void {
    this.buffer = "";
  }
}

// ---------------------------------------------------------------------------
// Linux /proc fallback poller
// ---------------------------------------------------------------------------

export interface ProcCwdReader {
  readlink(path: string): Promise<string>;
}

export const nodeProcCwdReader: ProcCwdReader = {
  readlink: (path) => fsPromises.readlink(path),
};

/** Read a live process's cwd via `/proc/<pid>/cwd`. Linux-only; `null` on any failure. */
export async function pollProcCwd(pid: number, reader: ProcCwdReader = nodeProcCwdReader): Promise<string | null> {
  try {
    return await reader.readlink(`/proc/${pid}/cwd`);
  } catch {
    return null;
  }
}

/**
 * Windows has no equivalently cheap way to read another process's current
 * working directory. Options considered and deferred (tracked in
 * `WIRING.md`):
 *   - Reading the target's PEB (`ProcessParameters->CurrentDirectory`) via
 *     `OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION)` +
 *     `NtQueryInformationProcess` + `ReadProcessMemory` — works, but is
 *     undocumented, needs 32/64-bit (and WOW64) layout handling, and needs a
 *     native addon or FFI (no pure-Node syscall surface for this).
 *   - Sysinternals-style handle enumeration (what `handle.exe` does) — same
 *     native-code requirement, higher overhead.
 *   - ETW process/file provider events — heavyweight for a per-surface
 *     poller; better suited to a future always-on daemon, not a poll call.
 * Until one of those lands, Windows relies entirely on the OSC 7 / OSC 9;9
 * in-band hints above. This stub exists so callers have one place to wire a
 * future implementation without changing the public API.
 */
export async function pollWindowsCwd(_pid: number): Promise<string | null> {
  return null;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface CwdTrackerOptions {
  procReader?: ProcCwdReader;
  maxBufferedBytesPerSurface?: number;
}

/** Composes the OSC parser (per surface) and the `/proc` fallback poller. */
export class CwdTracker {
  private readonly procReader: ProcCwdReader;
  private readonly maxBufferedBytesPerSurface: number | undefined;
  private readonly parsers = new Map<string, OscCwdParser>();

  constructor(options: CwdTrackerOptions = {}) {
    this.procReader = options.procReader ?? nodeProcCwdReader;
    this.maxBufferedBytesPerSurface = options.maxBufferedBytesPerSurface;
  }

  /**
   * Feed a chunk of raw PTY output for `surfaceId`. Returns the most recent
   * hint found in this chunk (last one wins when a chunk happens to contain
   * more than one sequence), or `null` when none was found.
   */
  ingest(surfaceId: string, chunk: string): CwdSnapshot | null {
    let parser = this.parsers.get(surfaceId);
    if (!parser) {
      parser = new OscCwdParser({ maxBufferedBytes: this.maxBufferedBytesPerSurface });
      this.parsers.set(surfaceId, parser);
    }
    const hints = parser.push(chunk);
    return hints.length > 0 ? (hints[hints.length - 1] as CwdSnapshot) : null;
  }

  /** Linux fallback poll via `/proc/<pid>/cwd`. `null` off-Linux or on failure. */
  async pollProc(pid: number, platform: NodeJS.Platform = process.platform): Promise<CwdSnapshot | null> {
    if (platform !== "linux") return null;
    const cwd = await pollProcCwd(pid, this.procReader);
    return cwd ? { cwd, source: "proc", host: null } : null;
  }

  /** Drop buffered OSC-parser state for a disposed surface. */
  dispose(surfaceId: string): void {
    this.parsers.delete(surfaceId);
  }

  disposeAll(): void {
    this.parsers.clear();
  }
}
