/**
 * The WSL discovery **relay file** — how the `cmux-win` CLI running *inside* a
 * WSL distro finds and authenticates to the Windows-side control server.
 *
 * A WSL distro cannot connect to the Windows named pipe, and there is no
 * ambient socket path. The app instead listens on a per-session loopback TCP
 * port with a generated password, and writes two small files that WSL can read
 * through `/mnt/c`:
 *
 *   relay.json  (0600)  JSON: { v, tcpPort, host, passwordRef, pid, startedAt }
 *   relay.pw    (0600)  the raw socket password (only when passwordRef==="file")
 *
 * Splitting the password into a sibling file keeps it out of the JSON (which
 * may be logged for diagnostics) and lets the app tighten just that file's
 * ACL. See the package README for the Windows-ACL caveat: files under `/mnt/c`
 * are exposed to WSL with the invoking user's Windows permissions, so the 0600
 * bit is advisory on the DrvFs mount — the real boundary is the loopback-only
 * bind plus the password.
 *
 * Location contract (Windows): `%LOCALAPPDATA%\cwinmux\relay\relay.json`.
 * In dev / this sandbox the app passes a userData-equivalent directory instead;
 * the reader/writer are directory-agnostic.
 */
import * as fs from "node:fs";
import * as path from "node:path";

export const RELAY_VERSION = 1 as const;
export const RELAY_FILE_NAME = "relay.json";
export const RELAY_PASSWORD_FILE_NAME = "relay.pw";

export type PasswordRef = "env" | "file";

export interface RelayInfo {
  readonly v: 1;
  readonly tcpPort: number;
  readonly host: string;
  readonly passwordRef: PasswordRef;
  readonly pid: number;
  readonly startedAt: string;
}

/** The Windows-side relay directory: `%LOCALAPPDATA%\cwinmux\relay`. */
export function windowsRelayDir(localAppData: string): string {
  return path.win32.join(localAppData, "cwinmux", "relay");
}

/** relay.json inside a relay directory (native path join). */
export function relayFilePath(dir: string): string {
  return path.join(dir, RELAY_FILE_NAME);
}

/** relay.pw inside a relay directory (native path join). */
export function relayPasswordFilePath(dir: string): string {
  return path.join(dir, RELAY_PASSWORD_FILE_NAME);
}

/**
 * Validate + parse relay JSON text. Throws on any shape violation so callers
 * can distinguish "not a relay file" (see {@link isRelayFileText}) from a
 * corrupt one.
 */
export function parseRelayInfo(text: string): RelayInfo {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new Error("relay file is not valid JSON");
  }
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
    throw new Error("relay file is not a JSON object");
  }
  const o = decoded as Record<string, unknown>;
  if (o.v !== RELAY_VERSION) throw new Error(`unsupported relay version: ${String(o.v)}`);
  if (typeof o.tcpPort !== "number" || !Number.isInteger(o.tcpPort) || o.tcpPort <= 0 || o.tcpPort > 65535) {
    throw new Error("relay file has an invalid tcpPort");
  }
  const host = typeof o.host === "string" && o.host.length > 0 ? o.host : "127.0.0.1";
  const passwordRef = o.passwordRef === "env" ? "env" : "file";
  const pid = typeof o.pid === "number" && Number.isInteger(o.pid) ? o.pid : 0;
  const startedAt = typeof o.startedAt === "string" ? o.startedAt : "";
  return { v: RELAY_VERSION, tcpPort: o.tcpPort, host, passwordRef, pid, startedAt };
}

/** True when the text parses as a valid relay file (never throws). */
export function isRelayFileText(text: string): boolean {
  try {
    parseRelayInfo(text);
    return true;
  } catch {
    return false;
  }
}

export interface WriteRelayInput {
  tcpPort: number;
  host?: string;
  pid?: number;
  /** Password to persist in the sibling relay.pw file (passwordRef becomes "file"). */
  password?: string;
  /** Override the timestamp (tests). */
  startedAt?: string;
}

export interface WrittenRelay {
  readonly relayPath: string;
  readonly passwordPath: string | null;
  readonly info: RelayInfo;
}

/**
 * Atomically write relay.json (and relay.pw when a password is given) into
 * `dir`, creating it if needed. Both files are chmod 0600 best-effort. Returns
 * the paths + the written {@link RelayInfo}.
 */
export function writeRelayFiles(dir: string, input: WriteRelayInput): WrittenRelay {
  fs.mkdirSync(dir, { recursive: true });
  const host = input.host ?? "127.0.0.1";
  const hasPassword = typeof input.password === "string" && input.password.length > 0;
  const info: RelayInfo = {
    v: RELAY_VERSION,
    tcpPort: input.tcpPort,
    host,
    passwordRef: hasPassword ? "file" : "env",
    pid: input.pid ?? process.pid,
    startedAt: input.startedAt ?? new Date().toISOString(),
  };

  const passwordPath = relayPasswordFilePath(dir);
  if (hasPassword) {
    writeFile0600(passwordPath, input.password!);
  } else {
    // No password this session: ensure a stale pw file can't grant access.
    try {
      fs.unlinkSync(passwordPath);
    } catch {
      /* nothing to remove */
    }
  }

  const relayPath = relayFilePath(dir);
  writeFile0600(relayPath, JSON.stringify(info));

  return { relayPath, passwordPath: hasPassword ? passwordPath : null, info };
}

/** Remove relay.json + relay.pw (used on app quit). Never throws. */
export function removeRelayFiles(dir: string): void {
  for (const p of [relayFilePath(dir), relayPasswordFilePath(dir)]) {
    try {
      fs.unlinkSync(p);
    } catch {
      /* already gone */
    }
  }
}

/** Read + validate relay.json at an absolute path. Throws on any problem. */
export function readRelayFile(relayPath: string): RelayInfo {
  const text = fs.readFileSync(relayPath, "utf8");
  return parseRelayInfo(text);
}

/**
 * Read the socket password for a relay whose `passwordRef === "file"` — from
 * relay.pw next to relay.json. Returns undefined when the ref is "env" (the
 * caller falls back to CMUX_SOCKET_PASSWORD) or the file is missing.
 */
export function readRelayPassword(relayPath: string, info: RelayInfo): string | undefined {
  if (info.passwordRef !== "file") return undefined;
  const pwPath = relayPasswordFilePath(path.dirname(relayPath));
  try {
    const pw = fs.readFileSync(pwPath, "utf8").trim();
    return pw.length > 0 ? pw : undefined;
  } catch {
    return undefined;
  }
}

export interface RelayConnection {
  /** A socket ref string usable by the control client: `host:port`. */
  readonly socketRef: string;
  readonly password: string | undefined;
  readonly info: RelayInfo;
}

/**
 * If `candidatePath` is a regular file that parses as a relay file, resolve it
 * to a TCP connection (socket ref + password). Returns null when the path is
 * not a relay file (a real socket / pipe / plain path) — the CLI then treats it
 * as an ordinary socket ref. Never throws.
 */
export function resolveRelayConnection(candidatePath: string): RelayConnection | null {
  if (candidatePath.startsWith("\\\\.\\pipe\\")) return null;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(candidatePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  let text: string;
  try {
    text = fs.readFileSync(candidatePath, "utf8");
  } catch {
    return null;
  }
  if (!isRelayFileText(text)) return null;
  const info = parseRelayInfo(text);
  return {
    socketRef: `${info.host}:${info.tcpPort}`,
    password: readRelayPassword(candidatePath, info),
    info,
  };
}

function writeFile0600(target: string, contents: string): void {
  // Write to a temp sibling then rename for atomicity; chmod best-effort.
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, contents, { mode: 0o600 });
  try {
    fs.chmodSync(tmp, 0o600);
  } catch {
    /* platforms without unix perms */
  }
  fs.renameSync(tmp, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    /* best-effort */
  }
}
