/**
 * @cmux-win/control-protocol — the cmux-compatible control plane for cmux-win:
 * newline-delimited JSON wire codec, unix/pipe/TCP transports over one
 * framing/auth core, server with the AppFacade seam, event bus, and client.
 *
 * See PROTOCOL-NOTES.md for the upstream contract this package mirrors.
 */
export {
  type JsonValue,
  type JsonObject,
  isJsonObject,
} from "./wire/json.js";
export {
  type ControlRequest,
  type ControlRequestParseDefect,
  type StrictParseResult,
  type ControlCallResult,
  parseRequestLenient,
  parseRequestStrict,
  encodeValue,
  encodeOk,
  encodeError,
  encodeResult,
  encodeResponseForDefect,
  ENCODE_FAILURE_RESPONSE,
  ok,
  err,
} from "./wire/codec.js";
export {
  LineDecoder,
  DEFAULT_MAX_LINE_BYTES,
  type LineDecoderResult,
} from "./wire/framing.js";
export {
  HandleRegistry,
  isUuid,
  type ControlHandleKind,
} from "./wire/handle-registry.js";
export {
  parseSocketRef,
  resolveSocketRefFromEnv,
  resolveSocketPassword,
  type SocketRef,
  type SocketEnvResolution,
} from "./transport/socket-ref.js";
export {
  listen,
  connect,
  type TransportListener,
} from "./transport/net-transport.js";
export {
  EventBus,
  subscribeParamsFromWire,
  EVENTS_PROTOCOL,
  EVENTS_VERSION,
  DEFAULT_REPLAY_LIMIT,
  DEFAULT_MAX_FRAME_BYTES,
  DEFAULT_MAX_PENDING_EVENTS,
  DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
  type EventBusOptions,
  type EventInput,
  type EventFrame,
  type SubscribeParams,
  type SubscriberSink,
  type Subscription,
} from "./server/event-bus.js";
export {
  ControlServer,
  type ControlServerOptions,
  type ConnectionContext,
  type CommandHandler,
  type V1CommandHandler,
} from "./server/control-server.js";
export {
  attachFacade,
  type AppFacade,
  type FacadeResult,
} from "./facade/app-facade.js";
export {
  planFromParams,
  reorderPayload,
  planReorderMany,
  planReorderOne,
  type ReorderOutcome,
  type ReorderPlanItem,
} from "./facade/workspace-order.js";
export {
  InMemoryFacade,
  type InMemoryFacadeOptions,
  type InMemoryWorkspace,
  type InMemorySurface,
  type RecordedSend,
} from "./facade/in-memory-facade.js";
export {
  ControlClient,
  ControlClientError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  type ControlClientOptions,
  type EventFrameHandler,
  type EventStreamHandle,
} from "./client/control-client.js";
