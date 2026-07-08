/** Minimal JSON value type (matches @cmux-win/control-protocol's shape). */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Strips `//` line and block comments from JSONC without touching string
 * bodies. String-aware state machine (copies escaped chars verbatim).
 */
export function stripJsonComments(input: string): string {
  let out = "";
  let inString = false;
  let stringQuote = "";
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i]!;
    const next = input[i + 1];
    if (inLine) {
      if (c === "\n") {
        inLine = false;
        out += c;
      }
      continue;
    }
    if (inBlock) {
      if (c === "*" && next === "/") {
        inBlock = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += c;
      if (c === "\\") {
        if (next !== undefined) {
          out += next;
          i += 1;
        }
      } else if (c === stringQuote) {
        inString = false;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inString = true;
      stringQuote = c;
      out += c;
      continue;
    }
    if (c === "/" && next === "/") {
      inLine = true;
      i += 1;
      continue;
    }
    if (c === "/" && next === "*") {
      inBlock = true;
      i += 1;
      continue;
    }
    out += c;
  }
  return out;
}

/** Removes trailing commas before `}`/`]` (string-aware). */
export function stripTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let stringQuote = "";
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i]!;
    if (inString) {
      out += c;
      if (c === "\\") {
        const next = input[i + 1];
        if (next !== undefined) {
          out += next;
          i += 1;
        }
      } else if (c === stringQuote) {
        inString = false;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inString = true;
      stringQuote = c;
      out += c;
      continue;
    }
    if (c === ",") {
      // Look ahead over whitespace for a closing bracket.
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) j += 1;
      if (input[j] === "}" || input[j] === "]") {
        continue; // drop the comma
      }
    }
    out += c;
  }
  return out;
}

/**
 * Parses JSONC (comments + trailing commas tolerated). Throws on genuinely
 * malformed JSON. Strips a leading BOM.
 */
export function parseJsonc<T = unknown>(source: string): T {
  const withoutBom = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const stripped = stripTrailingCommas(stripJsonComments(withoutBom));
  return JSON.parse(stripped) as T;
}

/** Reads a value by dotted/array path from a raw parsed object. undefined when absent. */
export function getRawByPath(root: unknown, path: string[]): JsonValue | undefined {
  let node: unknown = root;
  for (const segment of path) {
    if (!isJsonObject(node)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(node, segment)) return undefined;
    node = node[segment];
  }
  return node as JsonValue | undefined;
}

/** Splits a config path string ("a.b.c") into segments. Empty → []. */
export function splitPath(path: string): string[] {
  const trimmed = path.trim();
  if (trimmed.length === 0) return [];
  return trimmed.split(".").map((s) => s.trim());
}
