/**
 * WSLENV builder — makes identity env vars cross the Win32 → WSL boundary.
 *
 * Portions adapted from wmux (https://github.com/amirlehmam/wmux), MIT License,
 * Copyright (c) amirlehmam. See THIRD_PARTY_NOTICES.md.
 *
 * Without WSLENV, WSL strips every Windows env var when it launches a distro,
 * so the notification framework, sidebar metadata and the `cmux-win` CLI running
 * inside WSL can't see the host's identity vars. WSLENV lists which vars to
 * forward and how (the reference recipe lives at pty-manager.ts:136-150):
 *   - `/u`  = pass the var through to the WSL (Unix) side unchanged.
 *   - `/p`  = translate a single path between Win32 and WSL mount form.
 *   - `/up` = pass through AND translate the path (used for the CLI path var).
 *   - `/l`  = treat as a path list.
 * Flags may be combined; here we forward identity vars as `/u` and any path var
 * (the CLI location) as `/up`.
 */

export interface WslEnvVar {
  name: string;
  /** WSLENV flag string without the leading slash, e.g. "u" or "up". */
  flag: string;
}

/**
 * Identity + integration vars forwarded into every WSL spawn. Mirrors the
 * reference's `WMUX/u:WMUX_SURFACE_ID/u:WMUX_CLI/up:...` recipe, adapted to
 * cwinmux's dual CMUX_/CWINMUX_ identity so drop-in cmux agents keep working.
 */
export const DEFAULT_WSL_ENV_VARS: WslEnvVar[] = [
  { name: "CWINMUX", flag: "u" },
  { name: "CWINMUX_SURFACE_ID", flag: "u" },
  { name: "CMUX_SURFACE_ID", flag: "u" },
  { name: "CWINMUX_WORKSPACE_ID", flag: "u" },
  { name: "CMUX_WORKSPACE_ID", flag: "u" },
  { name: "CWINMUX_CLI", flag: "up" },
  { name: "CWINMUX_PIPE", flag: "u" },
  { name: "CWINMUX_PIPE_TOKEN", flag: "u" },
  { name: "CWINMUX_INTEGRATION", flag: "u" },
  // Relay discovery: for WSL spawns the app points these at the Windows-side
  // relay.json; /up makes WSL translate C:\...\relay.json -> /mnt/c/.../relay.json
  // so the in-WSL `cmux-win` CLI (and agent hook bridges) find the TCP endpoint
  // with zero setup. Password stays in relay.pw, never in env.
  { name: "CWINMUX_SOCKET_PATH", flag: "up" },
  { name: "CMUX_SOCKET_PATH", flag: "up" },
];

/** Format one var as its `NAME/flag` WSLENV entry. */
function formatEntry(v: WslEnvVar): string {
  return `${v.name}/${v.flag}`;
}

/**
 * Build the WSLENV value, appending our entries to any existing WSLENV.
 * The existing value is preserved first (colon-separated) so we never clobber a
 * WSLENV the user or a parent process already set.
 */
export function buildWslEnv(existing: string | undefined, vars: WslEnvVar[] = DEFAULT_WSL_ENV_VARS): string {
  const ours = vars.map(formatEntry).join(":");
  const trimmed = existing?.trim();
  return trimmed ? `${trimmed}:${ours}` : ours;
}
