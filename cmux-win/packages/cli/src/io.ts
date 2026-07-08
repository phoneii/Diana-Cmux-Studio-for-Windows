/**
 * The testable seams of the CLI: injected IO and the client factory.
 */
import type { JsonObject } from "@cmux-win/control-protocol";

/** Where the CLI writes; each call is one output line. */
export interface CliIO {
  stdout(line: string): void;
  stderr(line: string): void;
  readonly env: Record<string, string | undefined>;
  /** Platform for default-socket decisions; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
}

/** A live event-stream handle (matches the control client's shape). */
export interface CliEventStream {
  stop(): void;
  readonly done: Promise<void>;
}

/** The subset of the control-protocol client the CLI needs. */
export interface CliClient {
  request(method: string, params?: JsonObject): Promise<JsonObject>;
  sendV1(command: string): Promise<string>;
  /** Subscribe to the `events.stream` NDJSON stream (used by `cmux-win events`). */
  streamEvents?(params: JsonObject, onFrame: (frame: JsonObject) => void): CliEventStream;
  close(): void;
}

/** Creates a connected (and, when needed, authenticated) client. */
export type ClientFactory = (
  socketRef: string,
  options: { password?: string },
) => Promise<CliClient>;
