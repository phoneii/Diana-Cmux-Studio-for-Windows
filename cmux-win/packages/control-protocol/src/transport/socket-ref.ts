/**
 * Socket reference parsing shared by every transport (server and client).
 *
 * A "socket ref" string autodetects as one of:
 * - loopback TCP: `127.0.0.1:<port>` / `localhost:<port>` — mirrors the
 *   upstream CLI's endpoint parse (CLI/cmux.swift:2111-2128): exactly one
 *   `:`, loopback host only, valid port, and NOT starting with `/`.
 * - win32 named pipe: `\\.\pipe\<name>` (also `\\?\pipe\`, and the
 *   forward-slash spelling `//./pipe/` Node accepts).
 * - unix domain socket: anything else (a filesystem path).
 */

export type SocketRef =
  | { readonly kind: "unix"; readonly path: string }
  | { readonly kind: "pipe"; readonly path: string }
  | { readonly kind: "tcp"; readonly host: string; readonly port: number };

const PIPE_RE = /^(\\\\[.?]\\pipe\\|\/\/[.?]\/pipe\/)/i;
const TCP_RE = /^(127\.0\.0\.1|localhost):(\d{1,5})$/i;

/** Parses a socket ref string. Throws on an empty ref or invalid TCP port. */
export function parseSocketRef(raw: string): SocketRef {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Empty socket ref");
  }
  if (PIPE_RE.test(trimmed)) {
    return { kind: "pipe", path: trimmed };
  }
  if (!trimmed.startsWith("/")) {
    const tcp = TCP_RE.exec(trimmed);
    if (tcp !== null) {
      const port = Number(tcp[2]);
      if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error(`Invalid TCP port in socket ref: ${trimmed}`);
      }
      const host = tcp[1]!.toLowerCase() === "localhost" ? "127.0.0.1" : tcp[1]!;
      return { kind: "tcp", host, port };
    }
  }
  return { kind: "unix", path: trimmed };
}

/** Environment resolution outcome for the default socket ref. */
export interface SocketEnvResolution {
  readonly ref: string | undefined;
  /** Set when two same-family env vars are both set and differ (fatal). */
  readonly conflict: string | undefined;
}

function normalized(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves the default socket ref from the environment, honoring cmux's
 * variables first with `CWINMUX_*` aliases (docs/cli-contract.md:50-51):
 * `CMUX_SOCKET_PATH` is canonical, `CMUX_SOCKET` a deprecated alias; if both
 * are set and differ the CLI must fail before socket commands.
 */
export function resolveSocketRefFromEnv(
  env: Record<string, string | undefined>,
): SocketEnvResolution {
  for (const prefix of ["CMUX", "CWINMUX"] as const) {
    const canonical = normalized(env[`${prefix}_SOCKET_PATH`]);
    const legacy = normalized(env[`${prefix}_SOCKET`]);
    if (canonical !== undefined && legacy !== undefined && canonical !== legacy) {
      return {
        ref: undefined,
        conflict: `Refusing to choose socket: ${prefix}_SOCKET_PATH and ${prefix}_SOCKET differ. Use ${prefix}_SOCKET_PATH or unset ${prefix}_SOCKET.`,
      };
    }
    const ref = canonical ?? legacy;
    if (ref !== undefined) {
      return { ref, conflict: undefined };
    }
  }
  return { ref: undefined, conflict: undefined };
}

/**
 * Resolves the socket password: explicit value first, then
 * `CMUX_SOCKET_PASSWORD`, then the `CWINMUX_SOCKET_PASSWORD` alias.
 */
export function resolveSocketPassword(
  env: Record<string, string | undefined>,
  explicit?: string,
): string | undefined {
  return (
    normalized(explicit) ??
    normalized(env["CMUX_SOCKET_PASSWORD"]) ??
    normalized(env["CWINMUX_SOCKET_PASSWORD"])
  );
}
