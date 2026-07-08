/**
 * Output formatting: stable JSON printing and `--id-format` handling
 * (docs/cli-contract.md:43 — `refs|uuids|both` selects the handle format in
 * JSON and supported text output).
 */
import type { JsonObject, JsonValue } from "@cmux-win/control-protocol";
import type { IdFormat } from "./args.js";

/** Pretty-prints a JSON payload (single line, stable key order as produced). */
export function jsonString(value: JsonValue): string {
  return JSON.stringify(value);
}

const REF_KEY_RE = /^(ref|.*_ref)$/;
const ID_KEY_RE = /^(id|.*_id)$/;

function refKeyForIdKey(key: string): string {
  return key === "id" ? "ref" : `${key.slice(0, -3)}_ref`;
}

function idKeyForRefKey(key: string): string {
  return key === "ref" ? "id" : `${key.slice(0, -4)}_id`;
}

/**
 * Applies the `--id-format` mode to a payload:
 * - `both` (wire form) — unchanged
 * - `refs` — drop `id`/`*_id` keys that have a `ref`/`*_ref` sibling
 * - `uuids` — drop `ref`/`*_ref` keys that have an `id`/`*_id` sibling
 */
export function formatIDs(value: JsonValue, mode: IdFormat): JsonValue {
  if (mode === "both") return value;
  if (Array.isArray(value)) {
    return value.map((item) => formatIDs(item, mode));
  }
  if (typeof value !== "object" || value === null) return value;
  const object = value as JsonObject;
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(object)) {
    if (mode === "refs" && ID_KEY_RE.test(key)) {
      const sibling = refKeyForIdKey(key);
      if (sibling in object) continue;
    }
    if (mode === "uuids" && REF_KEY_RE.test(key)) {
      const sibling = idKeyForRefKey(key);
      if (sibling in object) continue;
    }
    result[key] = formatIDs(item, mode);
  }
  return result;
}

/**
 * The text handle for a row: ref by default, uuid when `--id-format uuids`,
 * `ref id` for `both` (upstream `textHandle` semantics).
 */
export function textHandle(row: JsonObject, mode: IdFormat, kind?: string): string {
  const refKey = kind !== undefined && `${kind}_ref` in row ? `${kind}_ref` : "ref";
  const idKey = kind !== undefined && `${kind}_id` in row ? `${kind}_id` : "id";
  const ref = typeof row[refKey] === "string" ? (row[refKey] as string) : undefined;
  const id = typeof row[idKey] === "string" ? (row[idKey] as string) : undefined;
  switch (mode) {
    case "uuids":
      return id ?? ref ?? "";
    case "both":
      return [ref, id].filter((part) => part !== undefined).join(" ");
    case "refs":
      return ref ?? id ?? "";
  }
}
