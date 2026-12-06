/**
 * Control server bootstrap: binds the cmux-compatible control socket at app
 * startup and dispatches its commands into the DesktopAppFacade.
 *
 * Socket ref resolution (server side):
 *   CWINMUX_SOCKET_PATH > CMUX_SOCKET_PATH > platform default
 *     - win32:  \\.\pipe\cwinmux   (named pipe; code path untestable on Linux)
 *     - else:   /tmp/cwinmux.sock  (cmux-compatible unix-socket default)
 *
 * CWINMUX_* is checked first ON THE SERVER deliberately: a dev launching the
 * app from inside a real cmux terminal inherits that cmux's CMUX_SOCKET_PATH,
 * and binding it would unlink the user's live cmux socket. CWINMUX_SOCKET_PATH
 * gives an unambiguous override. (The CLI keeps the cmux-canonical order via
 * resolveSocketRefFromEnv; the app injects both vars into spawned terminals,
 * so they always agree in-app.)
 *
 * Auth: when CMUX_SOCKET_PASSWORD / CWINMUX_SOCKET_PASSWORD is set, the
 * password gate applies to every transport (requireAuthForLocalTransports);
 * otherwise unix mode trusts filesystem permissions (0600, applied by the
 * transport) like upstream.
 */
import {
  ControlServer,
  attachFacade,
  resolveSocketPassword,
  type TransportListener,
} from "@cmux-win/control-protocol";
import { removeRelayFiles, writeRelayFiles } from "@cmux-win/wsl";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { app } from "electron";
import type { SessionHost } from "../../../../../packages/pty/src/session-host";
import type { WindowManager } from "../window-manager";
import { ok } from "@cmux-win/control-protocol";
import { DesktopAppFacade } from "./app-facade";
import { RendererBridge } from "./renderer-bridge";
import { TeamService } from "../agents/team-service";
import { DelegateService } from "../agents/delegate";
import { readDianaUsage } from "../diana-usage";
import type { NotificationService } from "../notifications/notification-service";
import type { WslService } from "../wsl/wsl-service";
import type { AgentService } from "../agents/agent-service";
import type { PanelService } from "../panels/panel-service";
import type { ConfigService } from "../config/config-service";
import type { EventService } from "../events/event-service";
import { registerBrowserMethods } from "../panels/browser-methods";

export interface ControlPlane {
  readonly server: ControlServer;
  readonly facade: DesktopAppFacade;
  /** The FOCUSED window's control bridge (M8 multi-window), or null if none. */
  readonly focusedBridge: () => RendererBridge | null;
  readonly listener: TransportListener | null;
  /** The socket ref the server bound (what spawned terminals should target). */
  readonly socketRef: string;
  /** The password required by the server (undefined = filesystem trust). */
  readonly password: string | undefined;
  /** The loopback-TCP relay port (the WSL bridge), or null when it failed. */
  readonly tcpPort: number | null;
  /** Absolute path of the relay.json the WSL side reads, or null. */
  readonly relayPath: string | null;
  close(): Promise<void>;
}

function normalized(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

/** Server-side socket ref resolution (see module doc for the order). */
export function resolveServerSocketRef(env: NodeJS.ProcessEnv = process.env): string {
  return (
    normalized(env.CWINMUX_SOCKET_PATH) ??
    normalized(env.CMUX_SOCKET_PATH) ??
    (process.platform === "win32" ? "\\\\.\\pipe\\cwinmux" : "/tmp/cwinmux.sock")
  );
}

/**
 * Starts the control plane. A bind failure (e.g. another cmux-win owns the
 * socket) is logged and reported with `listener: null` — the app must still
 * boot; only remote control is unavailable.
 */
export async function startControlServer(
  /** M8: window registry — the facade/team target the focused window's bridge. */
  windows: WindowManager,
  /** Resolves the focused window's control bridge (null when none). */
  focusedBridge: () => RendererBridge | null,
  host: SessionHost,
  /** Directory to write the WSL relay files into (userData/relay in dev). */
  relayDir: string,
  /** M3a: registers the `notification.*` methods + gets the bridge for toasts. */
  notifications?: NotificationService,
  /** M4: registers the `wsl.*` methods (enumeration + install-cli). */
  wsl?: WslService,
  /** M5: registers `agent.hook` + `agent.hooks.{setup,uninstall,status}`. */
  agents?: AgentService,
  /** M6: registers `browser.*` (open/navigate/back/forward/reload/get-url/focus). */
  panels?: PanelService,
  /** M7: shared event bus (from EventService) so events.stream sees real events. */
  events?: EventService,
  /** M7: registers `config.get`/`config.set`/`config.reload`. */
  config?: ConfigService,
  /** M7: `settings.open` — opens/focuses the Settings window. */
  onOpenSettings?: (section?: string) => void,
  /** M9: registers `system.top` / `system.kill` (task manager + `cmux-win top`). */
  top?: import("../panels/top-service").TopService,
  /** M9: registers `layout.save/list/get/open/delete` (saved layouts). */
  layouts?: import("../panels/layout-service").LayoutService,
  /** `send --submit`: AI messages delivered as one submit, held while the owner types. */
  aiSend?: import("./app-facade").AiSubmitter,
): Promise<ControlPlane> {
  const socketRef = resolveServerSocketRef();
  // Local (unix/pipe) transports keep the upstream policy: filesystem trust
  // unless the user configured CMUX_SOCKET_PASSWORD. The loopback-TCP relay
  // (the WSL bridge) ALWAYS needs a password, so when none is configured we
  // generate a per-session one — it authenticates only the TCP path (local
  // connections still have requiresAuth=false).
  const envPassword = resolveSocketPassword(process.env);
  const password = envPassword ?? randomBytes(24).toString("base64url");

  const facade = new DesktopAppFacade(focusedBridge, host, () => windows.focused()?.id ?? null, aiSend ?? null);
  const server = new ControlServer({
    password,
    // Only gate LOCAL transports when the user explicitly set a password.
    ...(envPassword !== undefined ? { requireAuthForLocalTransports: true } : {}),
    // M7: share the EventService's bus so events.stream delivers real events.
    ...(events !== undefined ? { eventBus: events.bus } : {}),
  });
  attachFacade(server, facade);
  // M3a: the notification.* methods are registered on the server via its
  // public register() API (the AppFacade interface lives in another package
  // and is out of this workstream's scope), and the bridge is handed over so
  // a toast click can navigate to the originating surface.
  if (notifications) {
    notifications.registerSocketMethods(server);
    // The per-window bridge resolver is wired by index.ts (it owns the bridge
    // map); toast-click navigation targets the surface's owning window.
  }
  // M4: wsl.list / wsl.install-cli.
  if (wsl) {
    wsl.registerSocketMethods(server);
  }
  // M5: agent.hook (bridge intake) + agent.hooks.{setup,uninstall,status}.
  if (agents) {
    agents.registerSocketMethods(server);
  }
  // M8: claude-teams — team.launch / team.spawn / team.list. Teammates land as
  // native splits of the current workspace (BridgeResolver → focused window).
  const teams = new TeamService(focusedBridge, host, agents ?? null);
  teams.registerSocketMethods(server);
  // agent.delegate / agent.pick_account: hand work to another Claude in a split,
  // on the account whose weekly limit resets first.
  new DelegateService(focusedBridge, host, agents ?? null, join(app.getPath("userData"), "accounts.json"), readDianaUsage).registerSocketMethods(server);
  // M6: browser.* — surface creation via the focused window's renderer bridge,
  // view control via the PanelService (both already in this process).
  if (panels) {
    registerBrowserMethods(server, focusedBridge, panels);
  }
  // M7: config.* (get/set/reload) + settings.open.
  if (config) {
    config.registerSocketMethods(server);
  }
  // M9: task manager / `cmux-win top` (system.top / system.kill).
  if (top) {
    top.registerSocketMethods(server);
  }
  // M9: saved layouts (layout.save/list/get/open/delete).
  if (layouts) {
    layouts.registerSocketMethods(server);
  }
  if (onOpenSettings) {
    server.register("settings.open", (params) => {
      const target = typeof params["section"] === "string" ? (params["section"] as string) : undefined;
      onOpenSettings(target);
      return ok({ opened: true, section: target ?? null });
    });
  }

  let listener: TransportListener | null = null;
  try {
    listener = await server.listen(socketRef);
    console.log(
      `[cmux-win] control server listening on ${socketRef}` +
        (envPassword !== undefined ? " (password auth required)" : ""),
    );
  } catch (error) {
    console.error(`[cmux-win] control server failed to bind ${socketRef}:`, error);
  }

  // M4: loopback-TCP relay for the WSL bridge. Ephemeral port (never collides);
  // the actual port is written into relay.json so the in-WSL CLI can find it.
  let tcpListener: TransportListener | null = null;
  let tcpPort: number | null = null;
  let relayPath: string | null = null;
  try {
    tcpListener = await server.listen({ kind: "tcp", host: "127.0.0.1", port: 0 });
    tcpPort = tcpListener.ref.kind === "tcp" ? tcpListener.ref.port : null;
    if (tcpPort !== null) {
      const written = writeRelayFiles(relayDir, { tcpPort, host: "127.0.0.1", password });
      relayPath = written.relayPath;
      console.log(`[cmux-win] WSL relay listening on 127.0.0.1:${tcpPort} (relay: ${relayPath})`);
    }
  } catch (error) {
    console.error("[cmux-win] failed to start the WSL relay:", error);
  }

  return {
    server,
    facade,
    focusedBridge,
    listener,
    socketRef,
    password,
    tcpPort,
    relayPath,
    async close(): Promise<void> {
      // Bridges are owned by the WindowManager wiring in index.ts; they are
      // disposed when their window closes.
      // Remove the relay files first so a stale relay never points at a dead
      // port after quit (the password never outlives the process).
      removeRelayFiles(relayDir);
      await server.close();
    },
  };
}
