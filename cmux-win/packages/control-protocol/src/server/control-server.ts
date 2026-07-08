/**
 * Control-socket server core: one framing/auth/dispatch core shared by the
 * unix, named-pipe, and loopback-TCP transports.
 *
 * Faithful to the upstream per-connection loop
 * (Sources/TerminalController.swift:1509-1586 + :918-1000):
 * - dual protocol per line: `{`-prefixed → v2 JSON envelope, else v1 string
 * - per-connection auth state, gated BEFORE dispatch when the transport's
 *   access mode requires password auth (TCP always does here)
 * - `events.stream` takes over the connection (NDJSON frames from the bus)
 * - unknown v2 method → `method_not_found` "Unknown method"; unknown v1
 *   command → `ERROR: Unknown command '<cmd>'. Use 'help' for available
 *   commands.`
 */
import type * as net from "node:net";
import {
  encodeError,
  encodeOk,
  encodeResponseForDefect,
  encodeResult,
  err,
  ok,
  parseRequestLenient,
  parseRequestStrict,
  type ControlCallResult,
  type ControlRequest,
} from "../wire/codec.js";
import { DEFAULT_MAX_LINE_BYTES, LineDecoder } from "../wire/framing.js";
import type { JsonObject } from "../wire/json.js";
import {
  listen,
  type TransportListener,
} from "../transport/net-transport.js";
import { parseSocketRef, type SocketRef } from "../transport/socket-ref.js";
import { EventBus, subscribeParamsFromWire } from "./event-bus.js";

/** Per-connection context handed to command handlers. */
export interface ConnectionContext {
  /** Whether this connection's access mode requires password auth. */
  readonly requiresAuth: boolean;
  /** Whether the connection has authenticated (always true post-gate). */
  readonly authenticated: boolean;
  /** The transport the connection arrived on. */
  readonly transport: SocketRef;
}

/** A dot-namespaced v2 command handler. */
export type CommandHandler = (
  params: JsonObject,
  context: ConnectionContext,
) => ControlCallResult | Promise<ControlCallResult>;

/** A legacy v1 string-command handler (`cmd` already stripped). */
export type V1CommandHandler = (
  args: string,
  context: ConnectionContext,
) => string | Promise<string>;

export interface ControlServerOptions {
  /** The socket password; required to bind a TCP listener. */
  readonly password?: string;
  /** Oversized-line guard (bytes); see PROTOCOL-NOTES OPEN-QUESTION. */
  readonly maxLineBytes?: number;
  /** Shared event bus; a private one is created when omitted. */
  readonly eventBus?: EventBus;
  /**
   * Require password auth on local (unix/pipe) transports too. Upstream unix
   * mode authenticates by file permissions instead; default false.
   */
  readonly requireAuthForLocalTransports?: boolean;
}

const AUTH_REQUIRED_MESSAGE = "Authentication required. Send auth <password> first.";
const AUTH_REQUIRED_V1 = "ERROR: Authentication required — send auth <password> first";

interface ConnectionState {
  authenticated: boolean;
  streaming: boolean;
  closed: boolean;
  readonly requiresAuth: boolean;
  readonly transport: SocketRef;
}

/** The control-plane server. */
export class ControlServer {
  readonly events: EventBus;

  private readonly handlers = new Map<string, CommandHandler>();
  private readonly v1Handlers = new Map<string, V1CommandHandler>();
  private readonly listeners: TransportListener[] = [];
  private readonly openSockets = new Set<net.Socket>();
  private readonly password: string | undefined;
  private readonly maxLineBytes: number;
  private readonly requireAuthForLocalTransports: boolean;
  private readonly ownsEventBus: boolean;

  constructor(options: ControlServerOptions = {}) {
    this.password = options.password;
    this.maxLineBytes = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
    this.requireAuthForLocalTransports = options.requireAuthForLocalTransports ?? false;
    this.ownsEventBus = options.eventBus === undefined;
    this.events = options.eventBus ?? new EventBus();

    // v1 ping is a wire builtin upstream (TerminalController.swift:1137-1138).
    this.v1Handlers.set("ping", () => "PONG");
    // auth.login on a non-password connection dispatches to the coordinator,
    // which acks with the current requirement (…+SystemMisc.swift:9-16). On a
    // password connection the pre-dispatch gate intercepts it instead.
    this.handlers.set("auth.login", (_params, context) =>
      ok({ authenticated: true, required: context.requiresAuth }),
    );
  }

  /** Registers a handler for a dot-namespaced v2 method. */
  register(method: string, handler: CommandHandler): void {
    this.handlers.set(method, handler);
  }

  /** Registers a handler for a legacy v1 string command. */
  registerV1(command: string, handler: V1CommandHandler): void {
    this.v1Handlers.set(command, handler);
  }

  /** The advertised v2 method list (for `system.capabilities`). */
  advertisedMethods(): string[] {
    return [...this.handlers.keys(), "events.stream"].sort();
  }

  /**
   * Binds a listener on a socket ref (unix path, `\\.\pipe\<name>`, or
   * `127.0.0.1:<port>`). TCP requires a configured password (the WSL bridge
   * mandate); unix/pipe rely on filesystem/namespace ACLs unless
   * `requireAuthForLocalTransports` is set.
   */
  async listen(refOrString: SocketRef | string): Promise<TransportListener> {
    const ref = typeof refOrString === "string" ? parseSocketRef(refOrString) : refOrString;
    if (ref.kind === "tcp" && this.password === undefined) {
      throw new Error(
        "Refusing to listen on TCP without a password (set CMUX_SOCKET_PASSWORD / options.password)",
      );
    }
    const listener = await listen(ref, {
      onConnection: (socket, transport) => this.handleConnection(socket, transport),
    });
    this.listeners.push(listener);
    return listener;
  }

  /** Closes every listener (and the bus, when owned). */
  async close(): Promise<void> {
    for (const socket of [...this.openSockets]) {
      socket.destroy();
    }
    this.openSockets.clear();
    await Promise.all(this.listeners.splice(0).map((listener) => listener.close()));
    if (this.ownsEventBus) {
      this.events.close();
    }
  }

  /** Wires one accepted socket into the framing/auth/dispatch core. */
  handleConnection(socket: net.Socket, transport: SocketRef): void {
    const state: ConnectionState = {
      authenticated: false,
      streaming: false,
      closed: false,
      requiresAuth:
        transport.kind === "tcp" ? true : this.requireAuthForLocalTransports,
      transport,
    };
    this.openSockets.add(socket);

    const decoder = new LineDecoder(this.maxLineBytes);
    const queue: string[] = [];
    let processing = false;

    const writeLine = (line: string): boolean => {
      if (state.closed || socket.destroyed) return false;
      return socket.write(line + "\n");
    };

    const closeConnection = () => {
      state.closed = true;
      this.openSockets.delete(socket);
      socket.destroy();
    };

    const pump = async (): Promise<void> => {
      if (processing) return;
      processing = true;
      try {
        while (queue.length > 0 && !state.closed && !state.streaming) {
          const line = queue.shift()!;
          const trimmed = line.trim();
          if (trimmed.length === 0) continue;
          await this.processLine(trimmed, state, socket, writeLine, closeConnection);
        }
      } finally {
        processing = false;
      }
    };

    socket.on("data", (data: Buffer) => {
      if (state.closed || state.streaming) return;
      const { lines, overflow } = decoder.push(data);
      if (overflow) {
        // cmux-win guard (upstream has no request-line cap; see notes).
        writeLine(
          encodeError(undefined, "invalid_request", "Line too long"),
        );
        closeConnection();
        return;
      }
      queue.push(...lines);
      void pump();
    });
    socket.on("error", () => closeConnection());
    socket.on("close", () => {
      state.closed = true;
      this.openSockets.delete(socket);
    });
  }

  // MARK: - Per-line processing (the upstream read loop, in order)

  private async processLine(
    trimmed: string,
    state: ConnectionState,
    socket: net.Socket,
    writeLine: (line: string) => boolean,
    closeConnection: () => void,
  ): Promise<void> {
    // 1. Password gate (upstream authResponseIfNeeded, :986-1000).
    if (state.requiresAuth) {
      const authResponse = this.authResponseIfNeeded(trimmed, state);
      if (authResponse !== undefined) {
        if (!writeLine(authResponse)) closeConnection();
        return;
      }
    }

    // 2. events.stream takes over the connection (upstream :1518-1528).
    const lenient = parseRequestLenient(trimmed);
    if (lenient !== null && lenient.method === "events.stream") {
      this.startEventStream(lenient, state, socket, writeLine);
      return;
    }

    // 3. Normal dispatch.
    const response = await this.dispatch(trimmed, state);
    if (response !== undefined) {
      if (!writeLine(response)) closeConnection();
    }
  }

  /**
   * The password handshake, byte-faithful to upstream
   * (TerminalController.swift:918-1000). Returns the response line when the
   * gate consumed the input, `undefined` to fall through to dispatch.
   */
  private authResponseIfNeeded(command: string, state: ConnectionState): string | undefined {
    // v2 login (passwordLoginV2ResponseIfNeeded, :954-984).
    if (command.startsWith("{")) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(command);
      } catch {
        decoded = undefined;
      }
      if (typeof decoded === "object" && decoded !== null && !Array.isArray(decoded)) {
        const object = decoded as JsonObject;
        const id = Object.prototype.hasOwnProperty.call(object, "id")
          ? object["id"]
          : undefined;
        const method =
          typeof object["method"] === "string" ? (object["method"] as string).trim() : "";
        if (method === "auth.login") {
          const params = object["params"];
          const provided =
            typeof params === "object" && params !== null && !Array.isArray(params)
              ? (params as JsonObject)["password"]
              : undefined;
          if (typeof provided !== "string") {
            return encodeError(id, "invalid_params", "auth.login requires params.password");
          }
          if (this.password === undefined) {
            return encodeError(
              id,
              "auth_unconfigured",
              "Password mode is enabled but no socket password is configured in Settings.",
            );
          }
          if (provided !== this.password) {
            return encodeError(id, "auth_failed", "Invalid password");
          }
          state.authenticated = true;
          return encodeOk(id, { authenticated: true });
        }
        if (!state.authenticated) {
          return encodeError(id, "auth_required", AUTH_REQUIRED_MESSAGE);
        }
        return undefined;
      }
      // Unparseable `{` line while unauthenticated → v1-shaped rejection
      // (upstream passwordAuthRequiredResponse falls back to the plain string
      // when the line does not decode as a JSON object, :920-923).
      if (!state.authenticated) {
        return AUTH_REQUIRED_V1;
      }
      return undefined;
    }

    // v1 login (passwordLoginV1ResponseIfNeeded, :929-952).
    const lowered = command.toLowerCase();
    if (lowered === "auth" || lowered.startsWith("auth ")) {
      if (this.password === undefined) {
        return "ERROR: Password mode is enabled but no socket password is configured in Settings.";
      }
      const provided = lowered === "auth" ? "" : command.slice(5);
      if (provided.length === 0) {
        return "ERROR: Missing password. Usage: auth <password>";
      }
      if (provided !== this.password) {
        return "ERROR: Invalid password";
      }
      state.authenticated = true;
      return "OK: Authenticated";
    }

    if (!state.authenticated) {
      return AUTH_REQUIRED_V1;
    }
    return undefined;
  }

  /** Dispatches one authenticated line; `undefined` = no reply (reserved). */
  private async dispatch(trimmed: string, state: ConnectionState): Promise<string | undefined> {
    if (trimmed.startsWith("{")) {
      const parsed = parseRequestStrict(trimmed);
      if (!parsed.ok) {
        return encodeResponseForDefect(parsed.defect);
      }
      return this.dispatchV2(parsed.request, state);
    }
    return this.dispatchV1(trimmed, state);
  }

  private async dispatchV2(request: ControlRequest, state: ConnectionState): Promise<string> {
    const handler = this.handlers.get(request.method);
    const context: ConnectionContext = {
      requiresAuth: state.requiresAuth,
      authenticated: state.requiresAuth ? state.authenticated : true,
      transport: state.transport,
    };
    if (handler === undefined) {
      return encodeError(request.id, "method_not_found", "Unknown method");
    }
    let result: ControlCallResult;
    try {
      result = await handler(request.params, context);
    } catch (error) {
      result = err(
        "internal_error",
        error instanceof Error ? error.message : "Command failed",
      );
    }
    return encodeResult(request.id, result);
  }

  private async dispatchV1(trimmed: string, state: ConnectionState): Promise<string> {
    const spaceIndex = trimmed.indexOf(" ");
    const cmd = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
    const args = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1);
    const handler = this.v1Handlers.get(cmd);
    if (handler === undefined) {
      return `ERROR: Unknown command '${cmd}'. Use 'help' for available commands.`;
    }
    const context: ConnectionContext = {
      requiresAuth: state.requiresAuth,
      authenticated: state.requiresAuth ? state.authenticated : true,
      transport: state.transport,
    };
    try {
      return await handler(args, context);
    } catch (error) {
      return `ERROR: ${error instanceof Error ? error.message : "Command failed"}`;
    }
  }

  // MARK: - events.stream takeover

  private startEventStream(
    request: ControlRequest,
    state: ConnectionState,
    socket: net.Socket,
    writeLine: (line: string) => boolean,
  ): void {
    state.streaming = true;
    const subscription = this.events.subscribe(subscribeParamsFromWire(request.params), {
      write: (line) => writeLine(line),
      end: () => {
        state.closed = true;
        this.openSockets.delete(socket);
        socket.end();
      },
    });
    socket.on("drain", () => subscription.drained());
    socket.on("close", () => subscription.unsubscribe());
    socket.on("error", () => subscription.unsubscribe());
  }
}
