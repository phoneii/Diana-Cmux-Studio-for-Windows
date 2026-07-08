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
} from "@cwinmux/control-protocol";
import type { BrowserWindow } from "electron";
import type { SessionHost } from "../../../../../packages/pty/src/session-host";
import { DesktopAppFacade } from "./app-facade";
import { RendererBridge } from "./renderer-bridge";
import type { NotificationService } from "../notifications/notification-service";

export interface ControlPlane {
  readonly server: ControlServer;
  readonly facade: DesktopAppFacade;
  readonly bridge: RendererBridge;
  readonly listener: TransportListener | null;
  /** The socket ref the server bound (what spawned terminals should target). */
  readonly socketRef: string;
  /** The password required by the server (undefined = filesystem trust). */
  readonly password: string | undefined;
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
 * Starts the control plane. A bind failure (e.g. another cwinmux owns the
 * socket) is logged and reported with `listener: null` — the app must still
 * boot; only remote control is unavailable.
 */
export async function startControlServer(
  win: BrowserWindow,
  host: SessionHost,
  /** M3a: registers the `notification.*` methods + gets the bridge for toasts. */
  notifications?: NotificationService,
): Promise<ControlPlane> {
  const socketRef = resolveServerSocketRef();
  const password = resolveSocketPassword(process.env);

  const bridge = new RendererBridge(win);
  const facade = new DesktopAppFacade(bridge, host);
  const server = new ControlServer({
    ...(password !== undefined ? { password, requireAuthForLocalTransports: true } : {}),
  });
  attachFacade(server, facade);
  // M3a: the notification.* methods are registered on the server via its
  // public register() API (the AppFacade interface lives in another package
  // and is out of this workstream's scope), and the bridge is handed over so
  // a toast click can navigate to the originating surface.
  if (notifications) {
    notifications.registerSocketMethods(server);
    notifications.setBridge(bridge);
  }

  let listener: TransportListener | null = null;
  try {
    listener = await server.listen(socketRef);
    console.log(
      `[cwinmux] control server listening on ${socketRef}` +
        (password !== undefined ? " (password auth required)" : ""),
    );
  } catch (error) {
    console.error(`[cwinmux] control server failed to bind ${socketRef}:`, error);
  }

  return {
    server,
    facade,
    bridge,
    listener,
    socketRef,
    password,
    async close(): Promise<void> {
      bridge.dispose();
      await server.close();
    },
  };
}
