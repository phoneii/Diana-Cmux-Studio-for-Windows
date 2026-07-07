/**
 * v2 request/response envelope codec — faithful port of upstream
 * `ControlRequestParser.swift` / `ControlResponseEncoder.swift`
 * (Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Wire/).
 *
 * See PROTOCOL-NOTES.md for the contract and citations.
 */
import { isJsonObject, type JsonObject, type JsonValue } from "./json.js";

/** A decoded v2 request envelope (upstream `ControlRequest`). */
export interface ControlRequest {
  /**
   * The caller-supplied request id, echoed back verbatim. `undefined` when
   * the request omitted it (encodes as JSON `null` in responses).
   */
  readonly id: JsonValue | undefined;
  /** The non-empty, whitespace-trimmed method name. */
  readonly method: string;
  /** The command parameters. Missing or non-object `params` decode as `{}`. */
  readonly params: JsonObject;
}

/** Strict-parse defect classification (upstream `ControlRequestParseError`). */
export type ControlRequestParseDefect =
  | { readonly kind: "invalidUtf8" }
  | { readonly kind: "invalidJson" }
  | { readonly kind: "notAnObject" }
  | { readonly kind: "missingMethod"; readonly id: JsonValue | undefined };

export type StrictParseResult =
  | { readonly ok: true; readonly request: ControlRequest }
  | { readonly ok: false; readonly defect: ControlRequestParseDefect };

/**
 * Builds the envelope from a decoded JSON object: trims `method`, defaults
 * non-object `params` to `{}` (upstream `request(fromObject:)`).
 */
function requestFromObject(object: JsonObject): ControlRequest {
  const id = Object.prototype.hasOwnProperty.call(object, "id")
    ? (object["id"] as JsonValue)
    : undefined;
  const rawMethod = object["method"];
  const method = typeof rawMethod === "string" ? rawMethod.trim() : "";
  const rawParams = object["params"];
  const params: JsonObject = isJsonObject(rawParams) ? rawParams : {};
  return { id, method, params };
}

/**
 * Leniently decodes a line, returning `null` unless it is a JSON object with
 * a non-empty `method` (upstream `lenientRequest(fromLine:)`). The line is
 * trimmed and must start with `{` — this is also the v1/v2 discriminator.
 */
export function parseRequestLenient(line: string): ControlRequest | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!isJsonObject(decoded)) return null;
  const request = requestFromObject(decoded);
  if (request.method.length === 0) return null;
  return request;
}

const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Strictly decodes a line, classifying every defect (upstream
 * `request(fromLine:)`). Accepts raw bytes so the `invalidUtf8` branch is
 * reachable (a JS string is always valid UTF-8 once decoded).
 */
export function parseRequestStrict(line: string | Uint8Array): StrictParseResult {
  let text: string;
  if (typeof line === "string") {
    text = line;
  } else {
    try {
      text = fatalUtf8Decoder.decode(line);
    } catch {
      return { ok: false, defect: { kind: "invalidUtf8" } };
    }
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    return { ok: false, defect: { kind: "invalidJson" } };
  }
  if (!isJsonObject(decoded)) {
    return { ok: false, defect: { kind: "notAnObject" } };
  }
  const request = requestFromObject(decoded);
  if (request.method.length === 0) {
    return { ok: false, defect: { kind: "missingMethod", id: request.id } };
  }
  return { ok: true, request };
}

// MARK: - Response encoding

/**
 * The fixed fallback emitted when a payload cannot be encoded (upstream
 * `ControlResponseEncoder.encodeFailureResponse`, byte-identical).
 */
export const ENCODE_FAILURE_RESPONSE =
  '{"ok":false,"error":{"code":"encode_error","message":"Failed to encode JSON"}}';

/**
 * Serializes a value as one line of JSON. The top level must be an object or
 * array (JSONSerialization rules); anything else collapses to
 * `ENCODE_FAILURE_RESPONSE`. Any embedded newline is escaped so the
 * line-oriented protocol never sees a break (a no-op for `JSON.stringify`,
 * kept for fidelity with the upstream encoder).
 */
export function encodeValue(value: JsonValue): string {
  if (value === null || typeof value !== "object") {
    return ENCODE_FAILURE_RESPONSE;
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(value);
  } catch {
    return ENCODE_FAILURE_RESPONSE;
  }
  if (typeof encoded !== "string") return ENCODE_FAILURE_RESPONSE;
  return encoded.replace(/\n/g, "\\n");
}

/** Encodes a success response: `{"id":…,"ok":true,"result":…}`. */
export function encodeOk(id: JsonValue | undefined, result: JsonValue): string {
  return encodeValue({ id: id ?? null, ok: true, result });
}

/**
 * Encodes a failure response: `{"id":…,"ok":false,"error":…}`.
 * `error.data` is omitted entirely when absent.
 */
export function encodeError(
  id: JsonValue | undefined,
  code: string,
  message: string,
  data?: JsonValue,
): string {
  const error: JsonObject = { code, message };
  if (data !== undefined) {
    error["data"] = data;
  }
  return encodeValue({ id: id ?? null, ok: false, error });
}

/**
 * Encodes the dispatcher error response for a request-envelope parse failure,
 * matching the upstream strings exactly. The UTF-8/JSON/object defects
 * predate id extraction, so those responses carry no `id` key; only
 * `missingMethod` echoes the id (upstream `response(for:)`).
 */
export function encodeResponseForDefect(defect: ControlRequestParseDefect): string {
  switch (defect.kind) {
    case "invalidUtf8":
      return encodeValue({
        ok: false,
        error: { code: "invalid_utf8", message: "Invalid UTF-8" },
      });
    case "invalidJson":
      return encodeValue({
        ok: false,
        error: { code: "parse_error", message: "Invalid JSON" },
      });
    case "notAnObject":
      return encodeValue({
        ok: false,
        error: { code: "invalid_request", message: "Expected JSON object" },
      });
    case "missingMethod":
      return encodeError(defect.id, "invalid_request", "Missing method");
  }
}

// MARK: - Call results

/**
 * A typed command outcome (upstream `ControlCallResult`): success payload, or
 * a coded error with optional structured data.
 */
export type ControlCallResult =
  | { readonly ok: true; readonly result: JsonValue }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly data?: JsonValue;
    };

/** Builds a success result. */
export function ok(result: JsonValue): ControlCallResult {
  return { ok: true, result };
}

/** Builds an error result. */
export function err(code: string, message: string, data?: JsonValue): ControlCallResult {
  return data === undefined ? { ok: false, code, message } : { ok: false, code, message, data };
}

/** Encodes a call result onto the wire (upstream `response(id:_:)`). */
export function encodeResult(id: JsonValue | undefined, result: ControlCallResult): string {
  if (result.ok) return encodeOk(id, result.result);
  return encodeError(id, result.code, result.message, result.data);
}
