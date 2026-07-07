/**
 * Plain JSON value types — the TypeScript twin of upstream `JSONValue.swift`
 * (Packages/macOS/CmuxControlSocket/Sources/CmuxControlSocket/Wire/JSONValue.swift).
 *
 * JS has a single `number` type, so the upstream int/double split collapses;
 * the wire bytes are identical for every value `JSON.stringify` can produce.
 */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

/** Whether a decoded value is a plain JSON object (not array/null). */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
