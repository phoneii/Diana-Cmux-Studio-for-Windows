/**
 * The hook bridge: a self-contained Node `.mjs` that agents invoke as a hook
 * command. It reads the hook payload from stdin, reads routing/socket context
 * from the environment, and posts a normalized event to the cmux-win control
 * socket, then exits 0 (so a hook never blocks or fails the agent's turn).
 *
 * Deliberate divergence from cmux: cmux wraps each hook command in a POSIX
 * `sh` snippet (guard env, background, `|| echo '{}'`). cmux-win makes the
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

/**
 * Substring that marks a cwinmux hook command / generated bridge file. It must
 * appear in the hook command regardless of platform, because ownership
 * detection (install idempotency, surgical uninstall) greps the stored command
 * for it. It is `cwinmux-bridge` (not `…​.mjs`) so it matches BOTH the POSIX
 * `node "…​/cwinmux-bridge.mjs"` form and the Windows `"…​\cwinmux-bridge.cmd"`
 * shim form (M8 Windows-native bridge fix).
 */
export const BRIDGE_MARKER = "cwinmux-bridge";

/** Basename of the installed bridge logic file (the `.mjs`). */
export const BRIDGE_FILENAME = "cwinmux-bridge.mjs";
/** Basename of the Windows cmd shim that runs the bridge via bundled Electron. */
export const BRIDGE_CMD_FILENAME = "cwinmux-bridge.cmd";
/** Basename of the POSIX sh shim (node-less fallback via bundled Electron). */
export const BRIDGE_SH_FILENAME = "cwinmux-bridge.sh";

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

/** Swap the `.mjs` bridge path's basename for a sibling shim basename. */
function siblingBridgePath(bridgePath: string, basename: string): string {
  const idx = Math.max(bridgePath.lastIndexOf("\\"), bridgePath.lastIndexOf("/"));
  const sep = bridgePath.includes("\\") ? "\\" : "/";
  const dir = idx >= 0 ? bridgePath.slice(0, idx) : "";
  return dir ? `${dir}${sep}${basename}` : basename;
}

/** Path of the Windows cmd shim next to the bridge `.mjs`. */
export function bridgeCmdPath(bridgePath: string): string {
  return siblingBridgePath(bridgePath, BRIDGE_CMD_FILENAME);
}
/** Path of the POSIX sh shim next to the bridge `.mjs`. */
export function bridgeShPath(bridgePath: string): string {
  return siblingBridgePath(bridgePath, BRIDGE_SH_FILENAME);
}

/**
 * The hook command string an agent config stores: launches the bridge with the
 * agent id + declared event name; the payload arrives on stdin. Paths are
 * double-quoted so spaces in the home dir don't break the command.
 *
 * M8 Windows-native bridge fix: on `win` the command invokes the generated
 * `cwinmux-bridge.cmd` shim, which runs the app's BUNDLED Electron as node
 * (`ELECTRON_RUN_AS_NODE=1`) — so a native-Windows install needs NO system
 * `node` (same mechanic as cli-shims.ts). On POSIX we keep `node "<mjs>"` (WSL
 * distros ship node), with the generated `cwinmux-bridge.sh` shim as the
 * node-less fallback a caller can select via `ctx.nodeCommand`.
 */
export function bridgeCommand(ctx: InstallContext, agentId: string, eventName: string): string {
  if (ctx.platform === "win") {
    return `"${bridgeCmdPath(ctx.bridgePath)}" ${agentId} ${eventName}`;
  }
  const node = ctx.nodeCommand ?? "node";
  return `${node} "${ctx.bridgePath}" ${agentId} ${eventName}`;
}

/**
 * The Windows cmd shim source. Sets `ELECTRON_RUN_AS_NODE=1` and execs the
 * app's own Electron binary against the bridge `.mjs`, forwarding argv. This is
 * what lets the hook run with no system node on native Windows.
 */
export function generateBridgeCmdShim(electronPath: string, bridgeMjsPath: string): string {
  return (
    `@echo off\r\n` +
    `rem cwinmux hook bridge shim (${BRIDGE_MARKER}); generated — do not edit\r\n` +
    `set ELECTRON_RUN_AS_NODE=1\r\n` +
    `"${electronPath}" "${bridgeMjsPath}" %*\r\n`
  );
}

/** The POSIX sh shim source (node-less fallback via bundled Electron). */
export function generateBridgeShShim(electronPath: string, bridgeMjsPath: string): string {
  return (
    `#!/bin/sh\n` +
    `# cwinmux hook bridge shim (${BRIDGE_MARKER}); generated — do not edit\n` +
    `ELECTRON_RUN_AS_NODE=1 exec "${electronPath}" "${bridgeMjsPath}" "$@"\n`
  );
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
// GENERATED. Posts an agent hook event to the cmux-win control socket, then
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
