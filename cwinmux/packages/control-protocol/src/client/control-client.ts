/**
 * Control-socket client: connect (unix path / named pipe / loopback TCP,
 * autodetected from a socket ref string), request/response with per-request
 * ids and a timeout, plus `events.stream` subscription.
 *
 * Mirrors the upstream CLI's SocketClient behavior (CLI/cmux.swift:2579-2635):
 * UUID request ids, plain-text `ERROR:` lines surfaced directly, `ok:true` →
 * result, otherwise a coded error.
 */
import { randomUUID } from "node:crypto";
import type * as net from "node:net";
import { connect } from "../transport/net-transport.js";
import { parseSocketRef, type SocketRef } from "../transport/socket-ref.js";
import { LineDecoder } from "../wire/framing.js";
import { encodeValue } from "../wire/codec.js";
import { isJsonObject, type JsonObject, type JsonValue } from "../wire/json.js";

export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

/** A v2 error response surfaced as an exception. */
export class ControlClientError extends Error {
  readonly code: string;
  readonly data: JsonValue | undefined;

  constructor(code: string, message: string, data?: JsonValue) {
    super(message);
    this.name = "ControlClientError";
    this.code = code;
    this.data = data;
  }
}

export interface ControlClientOptions {
  /**
   * Socket password. When set, the client authenticates with `auth.login`
   * immediately after connecting (required on the TCP transport; harmless on
   * local transports, where the server acks it).
   */
  readonly password?: string;
  /** Default per-request timeout. */
  readonly timeoutMs?: number;
}

interface PendingRequest {
  readonly id: string | undefined;
  readonly resolve: (line: string) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export type EventFrameHandler = (frame: JsonObject) => void;

export interface EventStreamHandle {
  stop(): void;
  readonly done: Promise<void>;
}

/** A connected control-socket client. */
export class ControlClient {
  readonly ref: SocketRef;

  private readonly socket: net.Socket;
  private readonly decoder = new LineDecoder();
  private readonly pending: PendingRequest[] = [];
  private readonly timeoutMs: number;
  private streaming: EventFrameHandler | undefined;
  private streamDone: (() => void) | undefined;
  private closed = false;

  private constructor(ref: SocketRef, socket: net.Socket, timeoutMs: number) {
    this.ref = ref;
    this.socket = socket;
    this.timeoutMs = timeoutMs;

    socket.on("data", (data: Buffer) => this.onData(data));
    const fail = (error: Error) => this.failAll(error);
    socket.on("error", fail);
    socket.on("close", () => fail(new Error("Connection closed")));
  }

  /** Connects (and authenticates when a password is provided). */
  static async connect(
    refOrString: SocketRef | string,
    options: ControlClientOptions = {},
  ): Promise<ControlClient> {
    const ref = typeof refOrString === "string" ? parseSocketRef(refOrString) : refOrString;
    const socket = await connect(ref);
    socket.setNoDelay?.(true);
    const client = new ControlClient(ref, socket, options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    if (options.password !== undefined) {
      try {
        await client.request("auth.login", { password: options.password });
      } catch (error) {
        // Auth failed (or timed out): close the socket so it can't keep the
        // process alive, then surface the error to the caller.
        client.close();
        throw error;
      }
    }
    return client;
  }

  /**
   * Sends one v2 request and returns the `result` object. Throws
   * `ControlClientError` on an error response.
   */
  async request(
    method: string,
    params: JsonObject = {},
    timeoutMs?: number,
  ): Promise<JsonObject> {
    const envelope = await this.requestRaw(method, params, timeoutMs);
    if (envelope["ok"] === true) {
      const result = envelope["result"];
      return isJsonObject(result) ? result : {};
    }
    const error = envelope["error"];
    if (isJsonObject(error)) {
      const code = typeof error["code"] === "string" ? (error["code"] as string) : "error";
      const message =
        typeof error["message"] === "string" ? (error["message"] as string) : "Unknown v2 error";
      throw new ControlClientError(code, message, error["data"]);
    }
    throw new ControlClientError("error", "v2 request failed");
  }

  /** Sends one v2 request and returns the full response envelope. */
  async requestRaw(
    method: string,
    params: JsonObject = {},
    timeoutMs?: number,
  ): Promise<JsonObject> {
    const id = randomUUID().toUpperCase();
    const line = encodeValue({ id, method, params });
    const raw = await this.sendLine(line, id, timeoutMs);
    if (raw.startsWith("ERROR:")) {
      // Plain-text pre-protocol errors (upstream CLI surfaces them directly).
      throw new ControlClientError("error", raw);
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      throw new ControlClientError("error", `Invalid v2 response: ${raw}`);
    }
    if (!isJsonObject(decoded)) {
      throw new ControlClientError("error", `Invalid v2 response: ${raw}`);
    }
    return decoded;
  }

  /** Sends one legacy v1 string command and returns its raw response line. */
  sendV1(command: string, timeoutMs?: number): Promise<string> {
    return this.sendLine(command, undefined, timeoutMs);
  }

  /**
   * Sends `events.stream` and hands every subsequent NDJSON frame (ack,
   * events, heartbeats) to the handler. The connection is dedicated to the
   * stream afterwards.
   */
  streamEvents(params: JsonObject, onFrame: EventFrameHandler): EventStreamHandle {
    if (this.streaming !== undefined) {
      throw new Error("Already streaming events on this connection");
    }
    this.streaming = onFrame;
    const done = new Promise<void>((resolve) => {
      this.streamDone = resolve;
    });
    this.socket.write(encodeValue({ id: randomUUID().toUpperCase(), method: "events.stream", params }) + "\n");
    return {
      stop: () => this.close(),
      done,
    };
  }

  /** Closes the connection. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.streamDone?.();
    this.socket.destroy();
  }

  private sendLine(
    line: string,
    id: string | undefined,
    timeoutMs?: number,
  ): Promise<string> {
    if (this.closed) return Promise.reject(new Error("Client closed"));
    if (this.streaming !== undefined) {
      return Promise.reject(new Error("Connection is dedicated to an event stream"));
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.pending.findIndex((entry) => entry.timer === timer);
        if (index !== -1) this.pending.splice(index, 1);
        reject(new Error(`Timed out waiting for response to ${id ?? line}`));
      }, timeoutMs ?? this.timeoutMs);
      timer.unref?.();
      this.pending.push({ id, resolve, reject, timer });
      this.socket.write(line + "\n");
    });
  }

  private onData(data: Buffer): void {
    const { lines } = this.decoder.push(data);
    for (const line of lines) {
      if (this.streaming !== undefined) {
        let frame: unknown;
        try {
          frame = JSON.parse(line);
        } catch {
          continue;
        }
        if (isJsonObject(frame)) this.streaming(frame);
        continue;
      }
      this.settle(line);
    }
  }

  private settle(line: string): void {
    if (this.pending.length === 0) return;
    // Match by id when the line is a JSON envelope carrying one; some
    // responses (v1 strings, parse-defect replies) have no id — those settle
    // the oldest pending request (requests are answered in order upstream).
    let matchedIndex = -1;
    if (line.startsWith("{")) {
      try {
        const decoded = JSON.parse(line);
        if (isJsonObject(decoded) && typeof decoded["id"] === "string") {
          matchedIndex = this.pending.findIndex((entry) => entry.id === decoded["id"]);
        }
      } catch {
        // Fall through to FIFO settle.
      }
    }
    const index = matchedIndex !== -1 ? matchedIndex : 0;
    const [entry] = this.pending.splice(index, 1);
    if (entry !== undefined) {
      clearTimeout(entry.timer);
      entry.resolve(line);
    }
  }

  private failAll(error: Error): void {
    this.streamDone?.();
    this.streamDone = undefined;
    for (const entry of this.pending.splice(0)) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
  }
}
