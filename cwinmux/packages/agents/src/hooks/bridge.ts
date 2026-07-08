/**
 * The hook bridge: a self-contained Node `.mjs` that agents invoke as a hook
 * command. It reads the hook payload from stdin, reads routing/socket context
 * from the environment, and posts a normalized event to the cwinmux control
 * socket, then exits 0 (so a hook never blocks or fails the agent's turn).
 *
 * Deliberate divergence from cmux: cmux wraps each hook command in a POSIX
 * `sh` snippet (guard env, background, `|| echo '{}'`). cwinmux makes the
 * BRIDGE self-guarding instead — it checks the disable env var and the socket
 * ref itself — so the same command works in cmd/pwsh/bash without a shell
 * wrapper. See WIRING.md.
 *
 * Stable-path rationale (from wmux setupHooks.ts): installers/updates move the
 * app's files, so the bridge is copied to a stable location and the hook
 * command points THERE, surviving app updates. See ATTRIBUTION.md.
 */

import type { InstallContext } from "./types.js";
import type { PlatformCtx } from "../catalog.js";

/** Control method the app must implement to receive bridged hook events. */
export const AGENT_HOOK_METHOD = "agent.hook";

/** Substring that marks a cwinmux hook command / generated bridge file. */
export const BRIDGE_MARKER = "cwinmux-bridge.mjs";

/** Basename of the installed bridge file. */
export const BRIDGE_FILENAME = "cwinmux-bridge.mjs";

function joinWin(base: string, ...segs: string[]): string {
  return [base.replace(/[\\/]+$/, ""), ...segs].join("\\");
}
function joinPosix(base: string, ...segs: string[]): string {
  return [base.replace(/\/+$/, ""), ...segs].join("/");
}

/**
 * The stable bridge install path for a world.
 *  - Windows native: `<userDataDir>\hooks\cwinmux-bridge.mjs`
 *    (userDataDir defaults to `%APPDATA%\cwinmux` semantics; the app should
 *    pass Electron's `app.getPath("userData")`).
 *  - POSIX / in-WSL: `~/.cwinmux/hooks/cwinmux-bridge.mjs`.
 */
export function defaultBridgeInstallPath(ctx: PlatformCtx, userDataDir?: string): string {
  if (ctx.platform === "win") {
    const base = userDataDir ?? joinWin(ctx.home, "AppData", "Roaming", "cwinmux");
    return joinWin(base, "hooks", BRIDGE_FILENAME);
  }
  return joinPosix(ctx.home, ".cwinmux", "hooks", BRIDGE_FILENAME);
}

/**
 * The hook command string an agent config stores: launches the bridge with the
 * agent id and the declared event name; the payload arrives on stdin. The path
 * is double-quoted so spaces in the home dir do not break the command.
 */
export function bridgeCommand(ctx: InstallContext, agentId: string, eventName: string): string {
  const node = ctx.nodeCommand ?? "node";
  return `${node} "${ctx.bridgePath}" ${agentId} ${eventName}`;
}

/**
 * Generates the bridge `.mjs` source. Dependency-free (node builtins only) so
 * it can be copied anywhere and run under any Node ≥18 / Electron-as-node.
 *
 * Env contract (honors cmux vars first, then `CWINMUX_*` aliases):
 *   CMUX_SOCKET_PATH        canonical socket ref (pipe `\\.\pipe\…`, TCP
 *                           `127.0.0.1:<port>`, or a unix path)
 *   CMUX_SOCKET             deprecated alias
 *   CMUX_SOCKET_PASSWORD    token for TCP/WSL bridge auth
 *   CMUX_SURFACE_ID         surface the agent runs in (routing)
 *   CMUX_WORKSPACE_ID       workspace the agent runs in (routing)
 *   CMUX_<AGENT>_HOOKS_DISABLED  set to "1" to make the bridge a no-op
 * WSL relay: if no socket ref is set, the bridge reads a relay file
 *   `$CWINMUX_RELAY_FILE` (or `/mnt/c/ProgramData/cwinmux/relay.json`) that the
 *   app writes with `{socket, password}` for in-WSL processes to discover the
 *   Windows-side loopback endpoint.
 */
export function generateBridgeScript(): string {
  return `#!/usr/bin/env node
// cwinmux hook bridge — ${BRIDGE_MARKER}
// GENERATED. Posts an agent hook event to the cwinmux control socket, then
// exits 0. Self-guarding and dependency-free (node builtins only).
import net from "node:net";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

const AGENT_ID = process.argv[2] || "unknown";
const EVENT = process.argv[3] || "unknown";
const env = process.env;

function norm(v) { const t = (v || "").trim(); return t.length ? t : undefined; }

// Per-agent disable switch (mirrors cmux CMUX_<AGENT>_HOOKS_DISABLED).
const disableVar = "CMUX_" + AGENT_ID.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase() + "_HOOKS_DISABLED";
if (env[disableVar] === "1") { process.exit(0); }

function resolveSocket() {
  const ref = norm(env.CWINMUX_SOCKET_PATH) || norm(env.CMUX_SOCKET_PATH) ||
              norm(env.CWINMUX_SOCKET) || norm(env.CMUX_SOCKET);
  const password = norm(env.CWINMUX_SOCKET_PASSWORD) || norm(env.CMUX_SOCKET_PASSWORD);
  if (ref) return { ref, password };
  // WSL relay-file fallback.
  const relay = norm(env.CWINMUX_RELAY_FILE) || "/mnt/c/ProgramData/cwinmux/relay.json";
  try {
    const j = JSON.parse(fs.readFileSync(relay, "utf8"));
    if (j && typeof j.socket === "string") return { ref: j.socket, password: norm(j.password) };
  } catch {}
  return { ref: undefined, password: undefined };
}

function parseRef(ref) {
  if (/^(\\\\\\\\[.?]\\\\pipe\\\\|\\/\\/[.?]\\/pipe\\/)/i.test(ref)) return { kind: "pipe", path: ref };
  const m = /^(127\\.0\\.0\\.1|localhost):(\\d{1,5})$/i.exec(ref);
  if (m) return { kind: "tcp", host: m[1] === "localhost" ? "127.0.0.1" : m[1], port: Number(m[2]) };
  return { kind: "unix", path: ref };
}

function readStdin() {
  return new Promise((resolve) => {
    let buf = "";
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(buf); } };
    try {
      if (process.stdin.isTTY) { finish(); return; }
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (c) => { buf += c; if (buf.length > 1 << 20) buf = buf.slice(-(1 << 20)); });
      process.stdin.on("end", finish);
      process.stdin.on("error", finish);
      setTimeout(finish, 500);
    } catch { finish(); }
  });
}

async function main() {
  const { ref, password } = resolveSocket();
  const raw = await readStdin();
  let payload;
  try { payload = raw && raw.trim() ? JSON.parse(raw) : {}; } catch { payload = { raw: String(raw).slice(0, 4096) }; }
  if (!ref) { process.exit(0); }

  const params = {
    agent: AGENT_ID,
    event: EVENT,
    surfaceId: norm(env.CWINMUX_SURFACE_ID) || norm(env.CMUX_SURFACE_ID) || null,
    workspaceId: norm(env.CWINMUX_WORKSPACE_ID) || norm(env.CMUX_WORKSPACE_ID) || null,
    payload,
  };
  if (password) params.password = password;
  const line = JSON.stringify({ id: randomUUID(), method: "${AGENT_HOOK_METHOD}", params }) + "\\n";

  const info = parseRef(ref);
  const opts = info.kind === "tcp" ? { host: info.host, port: info.port } : { path: info.path };
  await new Promise((resolve) => {
    let settled = false;
    const done = () => { if (!settled) { settled = true; try { sock.destroy(); } catch {} resolve(); } };
    const sock = net.connect(opts, () => { try { sock.write(line); } catch {} });
    sock.setEncoding("utf8");
    let acc = "";
    sock.on("data", (d) => { acc += d; if (acc.includes("\\n")) done(); });
    sock.on("error", done);
    sock.on("close", done);
    setTimeout(done, 2000);
  });
  process.exit(0);
}

main().catch(() => process.exit(0));
`;
}
