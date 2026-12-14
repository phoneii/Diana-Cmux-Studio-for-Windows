/**
 * Terminal IPC: wires renderer <-> SessionHost, plus the M1 surfaces —
 * OSC event routing, shell-integration spawn injection, theme delivery, and
 * web-link opening.
 *
 * Output batching: PTYs can emit many small chunks per frame. We coalesce
 * per-surface output and flush on a ~4ms timer so we send at most one
 * `term:data` IPC message per surface per flush window, keeping the IPC
 * message count (and renderer wakeups) sane under heavy output.
 *
 * OSC parsing sits on the same onData hot path but BEFORE batching and is
 * observe-only: one OscEventParser per surface (inside OscEventHub), the raw
 * stream is forwarded to the renderer unmodified.
 *
 * The keystroke path is intentionally thin: renderer write -> ipcMain.on ->
 * host.write, with no buffering or state store in between.
 */
import { ipcMain, shell } from "electron";
import { homedir, release } from "node:os";
import type { WindowManager } from "./window-manager";
import { delimiter, join } from "node:path";
import type { SessionEvents, SpawnSpec, SurfaceId } from "../../../../packages/pty/src/session-host";
import { Channels, type RendererSpawnSpec, type SpawnResult } from "../shared/ipc";
import { loadSessionHost, type LoadedHost } from "./session-host-loader";
import { resolveCommand } from "./shell-resolver";
import { integrationFor } from "./shell-integration";
import { OscEventHub } from "./osc-events";
import { ThemeService } from "./theme";
import type { NotificationService } from "./notifications/notification-service";
import type { MetadataService } from "./metadata/metadata-service";
import type { AgentService } from "./agents/agent-service";
import { registerDianaIpc } from "./diana-service";
import { profileEnvironment } from "./diana-profile";
import type { OwnerInput } from "./control/ai-send";

const FLUSH_MS = 4;

/** Collapse the home-directory prefix to `~` for a compact sidebar label. */
function collapseHome(p: string): string {
  const home = homedir();
  if (p === home) return "~";
  const sep = home.endsWith("\\") || home.endsWith("/") ? "" : p[home.length];
  if (p.startsWith(home) && (sep === "/" || sep === "\\")) {
    return "~" + p.slice(home.length);
  }
  return p;
}

export interface RegisteredIpc extends LoadedHost {
  oscHub: OscEventHub;
  theme: ThemeService;
}

/**
 * Per-spawn control-plane environment (M2p2): where the shims live, which
 * socket the in-terminal CLI should target, and whether it needs a password.
 */
export interface TerminalEnvConfig {
  /** userData/cli-bin shims dir to PATH-prepend (null = CLI unavailable). */
  shimsDir: string | null;
  /** The control socket ref the app server binds. */
  socketRef: string;
  /** Socket password when auth is enabled (propagated to CMUX_* vars). */
  password: string | undefined;
  /**
   * Late-binding relay.json path (the control server starts after terminal
   * IPC registers, so this resolves at spawn time). WSL spawns get their
   * CMUX_SOCKET_PATH pointed here instead of the local socket ref — WSLENV's
   * /up flag translates the Windows path to /mnt/... inside the distro, so
   * the in-WSL CLI and agent hook bridges discover the TCP endpoint with
   * zero setup (password stays in relay.pw, never in env).
   */
  getRelayPath?: () => string | null;
}

export async function registerTerminalIpc(
  /** M8 multi-window: broadcast term events to all windows (each renderer keys
   *  by surface id — disjoint per window — and ignores foreign surfaces). */
  windows: WindowManager,
  termEnv: TerminalEnvConfig,
  /** M3a: notification state machine — OSC notifications + surface binding. */
  notifications?: NotificationService,
  /** M3b: sidebar metadata pipeline — cwd ingest + per-workspace subscribe. */
  metadata?: MetadataService,
  /** M5: agent runtime detection + hook intake + raw-OSC suppression. */
  agents?: AgentService,
  /** Owner typing per pane, so `send --submit` never types over unsent input. */
  ownerInput?: OwnerInput,
  /** Keys for a sleeping pane (pane-sleep.ts): true = taken there, not sent to the shell. */
  heldInput?: (surfaceId: SurfaceId, data: string) => boolean,
): Promise<RegisteredIpc> {
  registerDianaIpc();
  const pending = new Map<SurfaceId, { chunks: string[]; timer: NodeJS.Timeout | null }>();

  const send = (channel: string, payload: unknown): void => {
    windows.broadcast(channel, payload);
  };

  // M1: per-surface OSC event extraction + routing (title/prompt-mark/notification).
  // M3a: OSC 9/777/99 notifications also drive the notification state machine.
  const oscHub = new OscEventHub(
    send,
    notifications
      ? (surfaceId, source, title, body) => {
          // M5: raw OSC 9/777 on a hook-integrated agent's surface is a
          // duplicate of the authoritative hook push — drop it (WIRING §2).
          if (source !== "osc99" && agents?.shouldSuppressOsc(surfaceId)) return;
          notifications.handleOscNotification(surfaceId, source, title, body);
        }
      : undefined,
    (surfaceId, mark) => agents?.promptMark(surfaceId, mark),
  );

  // M1: theme engine — resolve once, push again whenever the OS scheme flips.
  const theme = new ThemeService((payload) => send(Channels.theme, payload));

  const flush = (surfaceId: SurfaceId): void => {
    const buf = pending.get(surfaceId);
    if (!buf) return;
    if (buf.timer) {
      clearTimeout(buf.timer);
      buf.timer = null;
    }
    if (buf.chunks.length === 0) return;
    const data = buf.chunks.join("");
    buf.chunks = [];
    send(Channels.data, { surfaceId, data });
  };

  const events: SessionEvents = {
    onData(surfaceId, data) {
      // OSC extraction first (pre-batching, observe-only; stream unmodified).
      oscHub.feed(surfaceId, data);
      // M3b: same read-only tap feeds the metadata hub's cwd tracker (OSC 7 /
      // OSC 9;9). Cheap regex scan; safe on every chunk. Never mutates data.
      metadata?.ingest(surfaceId, data);
      // M5: agent detector + activity monitor share this observe-only tap.
      agents?.feed(surfaceId, data);
      let buf = pending.get(surfaceId);
      if (!buf) {
        buf = { chunks: [], timer: null };
        pending.set(surfaceId, buf);
      }
      buf.chunks.push(data);
      buf.timer ??= setTimeout(() => flush(surfaceId), FLUSH_MS);
    },
    onExit(surfaceId, exitCode) {
      flush(surfaceId); // drain buffered output before signalling exit
      pending.delete(surfaceId);
      oscHub.detach(surfaceId);
      notifications?.unbindSurface(surfaceId);
      metadata?.onExit(surfaceId);
      agents?.detachSurface(surfaceId);
      ownerInput?.forget(surfaceId);
      windows.unbindSurface(surfaceId);
      send(Channels.exit, { surfaceId, exitCode });
    },
  };

  const loaded = await loadSessionHost(events);
  const { host } = loaded;

  ipcMain.handle(Channels.spawn, async (event, spec: RendererSpawnSpec): Promise<SpawnResult> => {
    // M8: remember which window owns this surface (notification/toast routing).
    const owner = windows.bySender(event.sender);
    if (owner !== undefined) windows.bindSurface(spec.surfaceId, owner.id);
    const posixCwd = spec.cwd && spec.cwd.startsWith("/") ? spec.cwd : undefined;
    const resolveOpts: { distro?: string; posixCwd?: string } = {};
    if (spec.distro !== undefined) resolveOpts.distro = spec.distro;
    if (posixCwd !== undefined) resolveOpts.posixCwd = posixCwd;
    const resolved = resolveCommand(spec.shell, resolveOpts);

    // Shell integration: swap in the injection argv + env when this shell has
    // an OSC 133 integration (bash/zsh/pwsh) and the user hasn't opted out
    // (CWINMUX_SHELL_INTEGRATION=0). The injection argv is complete — it
    // replaces the default interactive argv rather than appending to it.
    const integration = integrationFor(resolved.file);
    const args = integration ? integration.extraArgs : resolved.args;

    // New surfaces start in the user's home directory unless the renderer
    // asked for a specific cwd (session restore, split cwd-inheritance later).
    // This gives the sidebar a meaningful cwd label and matches how a fresh
    // terminal tab behaves in cmux.
    const requestedCwd = spec.cwd ?? homedir();
    const effectiveCwd = requestedCwd === "~" ? homedir() : /^~[\\/]/.test(requestedCwd) ? join(homedir(), requestedCwd.slice(2)) : requestedCwd;
    const accountEnv = spec.profile === undefined ? {} : profileEnvironment(spec.profile);

    // M2p2 control-plane env: `cmux-win` shims on PATH, socket ref (+password)
    // for the in-terminal CLI, and the owning workspace id for caller context.
    // (CMUX_SURFACE_ID / CWINMUX_SURFACE_ID are stamped by packages/pty's
    // identity lib on every spawn.)
    const controlEnv: Record<string, string> = {
      CMUX_SOCKET_PATH: termEnv.socketRef,
      CWINMUX_SOCKET_PATH: termEnv.socketRef,
    };
    if (termEnv.shimsDir !== null) {
      controlEnv.PATH = termEnv.shimsDir + delimiter + (process.env.PATH ?? "");
    }
    if (termEnv.password !== undefined) {
      controlEnv.CMUX_SOCKET_PASSWORD = termEnv.password;
      controlEnv.CWINMUX_SOCKET_PASSWORD = termEnv.password;
    }
    if (spec.workspaceId !== undefined) {
      controlEnv.CMUX_WORKSPACE_ID = spec.workspaceId;
      controlEnv.CWINMUX_WORKSPACE_ID = spec.workspaceId;
    }
    // WSL spawns can't use the local socket/pipe ref — point them at the
    // relay file instead (see TerminalEnvConfig.getRelayPath).
    if (resolved.kind === "wsl") {
      const relayPath = termEnv.getRelayPath?.() ?? null;
      if (relayPath !== null) {
        controlEnv.CMUX_SOCKET_PATH = relayPath;
        controlEnv.CWINMUX_SOCKET_PATH = relayPath;
      }
    }

    const full: SpawnSpec = {
      surfaceId: spec.surfaceId,
      shell: resolved.kind,
      cols: spec.cols,
      rows: spec.rows,
      command: { file: resolved.file, args },
      cwd: effectiveCwd,
      env: { ...(integration?.extraEnv ?? {}), ...controlEnv, ...accountEnv },
    };
    if (spec.distro !== undefined) full.distro = spec.distro;

    oscHub.attach(spec.surfaceId);
    // M3a: bind surface→workspace so OSC/socket notifications attribute right.
    notifications?.bindSurface(spec.surfaceId, spec.workspaceId);
    // M5: begin agent detection for this surface (detector + activity tap).
    agents?.attachSurface(spec.surfaceId, spec.workspaceId);
    try {
      const { pid } = await host.spawn(full);
      // M3b: begin (or re-point) this workspace's metadata subscription, keyed
      // to the spawned shell's pid + real cwd (git/PR/ports scan root).
      metadata?.onSpawn(spec.surfaceId, spec.workspaceId, pid, effectiveCwd);
      return { pid, shell: resolved.kind, cwd: collapseHome(effectiveCwd),
        ...(process.platform === "win32" ? { windowsPty: { backend: "conpty" as const, buildNumber: Number.parseInt(release().split(".")[2] ?? "0", 10) } } : {}),
      };
    } catch (err) {
      oscHub.detach(spec.surfaceId);
      notifications?.unbindSurface(spec.surfaceId);
      agents?.detachSurface(spec.surfaceId);
      throw err;
    }
  });

  ipcMain.on(Channels.write, (_e, surfaceId: SurfaceId, data: string) => {
    if (heldInput?.(surfaceId, data)) return;
    ownerInput?.observe(surfaceId, data);
    host.write(surfaceId, data);
  });

  ipcMain.on(Channels.resize, (_e, surfaceId: SurfaceId, cols: number, rows: number) => {
    host.resize(surfaceId, cols, rows);
  });

  ipcMain.on(Channels.kill, (_e, surfaceId: SurfaceId) => {
    void host.kill(surfaceId);
  });

  // M1: bounded per-surface OSC event log (renderer test hook / e2e).
  ipcMain.handle(Channels.getOscEvents, (_e, surfaceId: SurfaceId) =>
    oscHub.getEvents(surfaceId),
  );

  // M1: current resolved theme for late-mounting renderers.
  ipcMain.handle(Channels.getTheme, () => theme.current());

  // M1: web-links addon → OS browser. http(s) only; anything else is dropped.
  ipcMain.on(Channels.openExternal, (_e, url: string) => {
    if (typeof url !== "string") return;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
    void shell.openExternal(url).catch((err) => {
      console.warn(`[cmux-win] openExternal failed for ${url}:`, err);
    });
  });

  return { ...loaded, oscHub, theme };
}
