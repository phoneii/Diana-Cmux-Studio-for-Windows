/**
 * Comment-preserving JSONC editor: set/remove a value by object path while
 * leaving every comment and formatting decision elsewhere in the document
 * untouched.
 *
 * This is a faithful TypeScript port of upstream cmux's `JSONCObjectEditor`
 * (`Sources/JSONCParser.swift`, `Sources/JSONCObjectEditor+Set.swift`,
 * `Sources/JSONCObjectEditor+Remove.swift`, pinned `bd0b24b`). Where Swift
 * walks `String.Index` values, this port uses numeric UTF-16 offsets (plain
 * JS string indices); every helper name mirrors its Swift counterpart so the
 * two stay diffable.
 *
 * Semantics preserved from cmux:
 *   - insert a new key at the end of its object, indented like its siblings,
 *     adding the separating comma to the previous last property when missing;
 *   - replace an existing key's value in place;
 *   - create intermediate objects for a deep path that does not yet exist;
 *   - removal eats the entry's own line (leading indent, trailing comma, a
 *     line comment on its closing line, and one line terminator), and refuses
 *     (returns null) rather than risk editing around a block comment.
 */
import type { JsonValue } from "./json.js";

const EOF = -1;

/** A parsed object's brace offsets and its direct properties. */
interface ObjectRange {
  openBrace: number;
  /** Offset of the matching `}`. */
  closeBrace: number;
  properties: PropertyRange[];
}

/** One `"key": value` property; offsets are half-open where noted. */
interface PropertyRange {
  key: string;
  /** Offset of the opening quote of the key. */
  keyStart: number;
  /** Offset of the first char of the value (post whitespace/comments). */
  valueStart: number;
  /** Offset just past the last char of the value. */
  valueEnd: number;
}

function isLineTerminator(ch: string): boolean {
  return ch === "\n" || ch === "\r";
}

function propertyNamed(object: ObjectRange, key: string): PropertyRange | undefined {
  return object.properties.find((p) => p.key === key);
}

// MARK: - Lexing

/**
 * Parses a JSON string literal starting at the opening quote. Returns the
 * offset just past the closing quote and the decoded value, or null on a
 * malformed/unterminated string.
 */
function parseJsonString(
  source: string,
  start: number,
): { start: number; end: number; value: string } | null {
  if (start >= source.length || source[start] !== '"') return null;
  let i = start + 1;
  let escaped = false;
  while (i < source.length) {
    const ch = source[i]!;
    if (escaped) {
      escaped = false;
    } else if (ch === "\\") {
      escaped = true;
    } else if (ch === '"') {
      const end = i + 1;
      const raw = source.slice(start, end);
      try {
        const value = JSON.parse(raw) as unknown;
        if (typeof value !== "string") return null;
        return { start, end, value };
      } catch {
        return null;
      }
    }
    i += 1;
  }
  return null;
}

/** Offset of the container's matching `}`/`]`, or null when unbalanced. */
function matchingContainerEnd(source: string, start: number): number | null {
  const opening = source[start];
  let closing: string;
  if (opening === "{") closing = "}";
  else if (opening === "[") closing = "]";
  else return null;

  const stack: string[] = [closing];
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === '"') {
      const parsed = parseJsonString(source, i);
      if (parsed === null) return null;
      i = parsed.end;
      continue;
    }
    if (ch === "/") {
      const next = source[i + 1];
      if (next === "/") {
        i += 2;
        while (i < source.length && !isLineTerminator(source[i]!)) i += 1;
        continue;
      }
      if (next === "*") {
        i += 2;
        while (i < source.length) {
          if (source[i] === "*" && source[i + 1] === "/") {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
    }
    if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    }
    i += 1;
  }
  return null;
}

/** Offset just past the value beginning at `start`, or null when malformed. */
function skipValue(source: string, start: number): number | null {
  if (start >= source.length) return null;
  const ch = source[start]!;
  if (ch === "{" || ch === "[") {
    const end = matchingContainerEnd(source, start);
    return end === null ? null : end + 1;
  }
  if (ch === '"') {
    const parsed = parseJsonString(source, start);
    return parsed === null ? null : parsed.end;
  }
  let i = start;
  while (i < source.length) {
    const cur = source[i]!;
    if (cur === "," || cur === "}" || cur === "]" || /\s/.test(cur)) return i;
    if (cur === "/") {
      const next = source[i + 1];
      if (next === "/" || next === "*") return i;
    }
    i += 1;
  }
  return i;
}

/** Advances past whitespace and `//` / block comments. */
function skipWhitespaceAndComments(source: string, start: number): number {
  let i = start;
  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch) || ch === "﻿") {
      i += 1;
      continue;
    }
    if (ch === "/") {
      const next = source[i + 1];
      if (next === "/") {
        i += 2;
        while (i < source.length && !isLineTerminator(source[i]!)) i += 1;
        continue;
      }
      if (next === "*") {
        i += 2;
        while (i < source.length) {
          if (source[i] === "*" && source[i + 1] === "/") {
            i += 2;
            break;
          }
          i += 1;
        }
        continue;
      }
    }
    return i;
  }
  return i;
}

function parseObject(source: string, openBrace: number): ObjectRange | null {
  if (openBrace >= source.length || source[openBrace] !== "{") return null;
  const closeBrace = matchingContainerEnd(source, openBrace);
  if (closeBrace === null) return null;

  const properties: PropertyRange[] = [];
  let i = openBrace + 1;
  for (;;) {
    i = skipWhitespaceAndComments(source, i);
    if (i >= closeBrace) {
      return { openBrace, closeBrace, properties };
    }
    if (source[i] === ",") {
      i += 1;
      continue;
    }
    if (source[i] !== '"') return null;
    const parsedKey = parseJsonString(source, i);
    if (parsedKey === null) return null;

    i = skipWhitespaceAndComments(source, parsedKey.end);
    if (i >= closeBrace || source[i] !== ":") return null;
    i += 1;
    const valueStart = skipWhitespaceAndComments(source, i);
    if (valueStart >= closeBrace) return null;
    const valueEnd = skipValue(source, valueStart);
    if (valueEnd === null) return null;

    properties.push({ key: parsedKey.value, keyStart: parsedKey.start, valueStart, valueEnd });
    i = valueEnd;
  }
}

function rootObject(source: string): ObjectRange | null {
  let i = skipWhitespaceAndComments(source, 0);
  if (i < source.length && source[i] === "﻿") {
    i = skipWhitespaceAndComments(source, i + 1);
  }
  if (i >= source.length || source[i] !== "{") return null;
  return parseObject(source, i);
}

// MARK: - Formatting helpers

function preferredNewline(source: string): string {
  if (source.includes("\r\n")) return "\r\n";
  if (source.includes("\r")) return "\r";
  return "\n";
}

function withPreferredNewline(text: string, newline: string): string {
  return newline === "\n" ? text : text.replace(/\n/g, newline);
}

/** Indentation (spaces/tabs) of the line containing `index`. */
function indentationBeforeLine(source: string, index: number): string {
  let lineStart = index;
  while (lineStart > 0 && !isLineTerminator(source[lineStart - 1]!)) lineStart -= 1;
  let indent = "";
  let cursor = lineStart;
  while (cursor < source.length) {
    const ch = source[cursor]!;
    if (ch === " " || ch === "\t") {
      indent += ch;
      cursor += 1;
      continue;
    }
    break;
  }
  return indent;
}

function startOfLine(source: string, index: number): number {
  let lineStart = index;
  while (lineStart > 0 && !isLineTerminator(source[lineStart - 1]!)) lineStart -= 1;
  return lineStart;
}

/** Child-property indent: sibling indent of the object's closing brace + 2. */
function propertyIndentFor(source: string, object: ObjectRange): string {
  return indentationBeforeLine(source, object.closeBrace) + "  ";
}

/** Re-indents continuation lines of a multi-line value by the property indent. */
function valueJsonForProperty(valueJson: string, propertyIndent: string): string {
  const lines = valueJson.split("\n");
  if (lines.length === 0) return valueJson;
  const [first, ...rest] = lines;
  return [first, ...rest.map((line) => propertyIndent + line)].join("\n");
}

function propertyText(key: string, valueJson: string, indent: string): string {
  return `${indent}${JSON.stringify(key)}: ${valueJsonForProperty(valueJson, indent)}`;
}

function hasTrailingComma(
  source: string,
  property: PropertyRange | undefined,
  closeBrace: number,
): boolean {
  if (property === undefined) return false;
  const i = skipWhitespaceAndComments(source, property.valueEnd);
  return i < closeBrace && source[i] === ",";
}

/** Inserts a new property line just before the object's closing brace. */
function inserting(source: string, propertyTextValue: string, object: ObjectRange): string {
  const newline = preferredNewline(source);
  const closingIndent = indentationBeforeLine(source, object.closeBrace);
  const normalized = withPreferredNewline(propertyTextValue, newline);

  let updated = source;
  let closeOffset = object.closeBrace;

  const last = object.properties[object.properties.length - 1];
  if (last !== undefined && !hasTrailingComma(source, last, object.closeBrace)) {
    // Insert the separating comma right after the previous value.
    updated = updated.slice(0, last.valueEnd) + "," + updated.slice(last.valueEnd);
    closeOffset += 1;
  }

  updated =
    updated.slice(0, closeOffset) +
    `${newline}${normalized}${newline}${closingIndent}` +
    updated.slice(closeOffset);
  return updated;
}

function replacing(source: string, from: number, to: number, replacement: string): string {
  return source.slice(0, from) + replacement + source.slice(to);
}

/** Serializes a JS value to JSON with 2-space indentation (cmux style). */
export function toJsonValueText(value: JsonValue): string {
  return JSON.stringify(value, null, 2);
}

// MARK: - Public API

/** Thrown when the document is not a JSONC object (cannot be edited safely). */
export class JsoncEditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JsoncEditError";
  }
}

/**
 * Returns `source` with the value at `path` set to `value`, preserving comments
 * and formatting elsewhere. Missing intermediate objects are created. Throws
 * `JsoncEditError` when the root (or a path segment that must be an object) is
 * not a JSONC object.
 *
 * `path` must be non-empty; the last element is the key to set.
 */
export function setByPath(source: string, path: string[], value: JsonValue): string {
  if (path.length === 0) throw new JsoncEditError("empty path");
  const root = rootObject(source);
  if (root === null) throw new JsoncEditError("malformed object");
  const objectPath = path.slice(0, -1);
  const key = path[path.length - 1]!;
  const valueJson = toJsonValueText(value);
  return settingProperty(objectPath, key, valueJson, root, source);
}

function settingProperty(
  objectPath: string[],
  key: string,
  valueJson: string,
  object: ObjectRange,
  source: string,
): string {
  const nextKey = objectPath[0];
  if (nextKey === undefined) {
    const property = propertyNamed(object, key);
    if (property !== undefined) {
      const indent = indentationBeforeLine(source, property.keyStart);
      const replacement = withPreferredNewline(
        valueJsonForProperty(valueJson, indent),
        preferredNewline(source),
      );
      return replacing(source, property.valueStart, property.valueEnd, replacement);
    }
    const indent = propertyIndentFor(source, object);
    return inserting(source, propertyText(key, valueJson, indent), object);
  }

  const nextProperty = propertyNamed(object, nextKey);
  if (nextProperty !== undefined) {
    const valueStart = skipWhitespaceAndComments(source, nextProperty.valueStart);
    if (valueStart >= source.length || source[valueStart] !== "{") {
      throw new JsoncEditError(`path segment is not an object: ${nextKey}`);
    }
    const childObject = parseObject(source, valueStart);
    if (childObject === null) {
      throw new JsoncEditError(`path segment is not an object: ${nextKey}`);
    }
    return settingProperty(objectPath.slice(1), key, valueJson, childObject, source);
  }

  const indent = propertyIndentFor(source, object);
  const nestedValueJson = nestedObjectValueJson(objectPath.slice(1), key, valueJson);
  return inserting(source, propertyText(nextKey, nestedValueJson, indent), object);
}

function nestedObjectValueJson(objectPath: string[], key: string, valueJson: string): string {
  const childIndent = "  ";
  const nextKey = objectPath[0];
  const childProperty =
    nextKey === undefined
      ? propertyText(key, valueJson, childIndent)
      : propertyText(
          nextKey,
          nestedObjectValueJson(objectPath.slice(1), key, valueJson),
          childIndent,
        );
  return `{\n${childProperty}\n}`;
}

/**
 * Returns `source` with the property at `path` removed, preserving comments and
 * formatting elsewhere. Missing path segments / a missing leaf key are no-ops
 * (returns `source`). Returns `null` when the shape is unexpected or removal
 * would require editing around a block comment (fail closed, like cmux).
 */
export function removeByPath(source: string, path: string[]): string | null {
  if (path.length === 0) return null;
  const root = rootObject(source);
  if (root === null) return null;

  const objectPath = path.slice(0, -1);
  const key = path[path.length - 1]!;

  let object = root;
  for (const segment of objectPath) {
    const property = propertyNamed(object, segment);
    if (property === undefined) return source;
    const valueStart = skipWhitespaceAndComments(source, property.valueStart);
    if (valueStart >= source.length || source[valueStart] !== "{") return null;
    const childObject = parseObject(source, valueStart);
    if (childObject === null) return null;
    object = childObject;
  }

  const child = propertyNamed(object, key);
  if (child === undefined) return source;
  return removingChild(source, child, object);
}

function removingChild(source: string, child: PropertyRange, parentObject: ObjectRange): string | null {
  const removeStart = startOfLine(source, child.keyStart);
  let removeEnd = child.valueEnd;

  // Trailing spaces, then an optional trailing comma.
  removeEnd = advancingOverSpaces(source, removeEnd);
  let hadTrailingComma = false;
  if (removeEnd < source.length && source[removeEnd] === ",") {
    hadTrailingComma = true;
    removeEnd += 1;
    removeEnd = advancingOverSpaces(source, removeEnd);
  }
  // A line comment on the entry's closing line belongs to the entry.
  if (source.startsWith("//", removeEnd)) {
    while (removeEnd < source.length && !isLineTerminator(source[removeEnd]!)) removeEnd += 1;
  }
  // Consume one line terminator so no blank line is left behind.
  if (removeEnd < source.length && isLineTerminator(source[removeEnd]!)) {
    if (source.startsWith("\r\n", removeEnd)) removeEnd += 2;
    else removeEnd += 1;
  }

  if (!hadTrailingComma) {
    const comma = precedingCommaIndex(source, removeStart);
    if (comma === null) {
      if (parentObject.properties.length === 1) {
        return replacing(source, removeStart, removeEnd, "");
      }
      return null;
    }
    if (comma >= removeStart) return null;
    return (
      source.slice(0, comma) + source.slice(comma + 1, removeStart) + source.slice(removeEnd)
    );
  }

  return replacing(source, removeStart, removeEnd, "");
}

function advancingOverSpaces(source: string, index: number): number {
  let cursor = index;
  while (cursor < source.length && (source[cursor] === " " || source[cursor] === "\t")) cursor += 1;
  return cursor;
}

/**
 * Finds the comma separating the previous property from the one starting at
 * `limit`, scanning back over whitespace and line comments. Returns null when
 * anything else (e.g. a block comment) is in the way.
 */
function precedingCommaIndex(source: string, limit: number): number | null {
  let cursor = limit;
  while (cursor > 0) {
    const prev = cursor - 1;
    const ch = source[prev]!;
    if (ch === " " || ch === "\t" || isLineTerminator(ch)) {
      cursor = prev;
      continue;
    }
    if (ch === ",") return prev;
    // The non-whitespace tail might be a trailing line comment.
    const lineStart = startOfLine(source, prev);
    const commentStart = lineCommentStart(source, lineStart);
    if (commentStart === null || commentStart > prev) return null;
    cursor = commentStart;
  }
  return null;
}

/** Forward-lexes one line (string-aware) and returns where a `//` starts. */
function lineCommentStart(source: string, lineStart: number): number | null {
  let cursor = lineStart;
  let insideString = false;
  while (cursor < source.length && !isLineTerminator(source[cursor]!)) {
    const ch = source[cursor]!;
    if (insideString) {
      if (ch === "\\") {
        cursor += 1;
        if (cursor >= source.length) return null;
      } else if (ch === '"') {
        insideString = false;
      }
    } else if (ch === '"') {
      insideString = true;
    } else if (ch === "/" && source[cursor + 1] === "/") {
      return cursor;
    }
    cursor += 1;
  }
  return null;
}

// Exported for tests that want to assert the parser layer directly.
export const __internal = { rootObject, parseObject, skipWhitespaceAndComments, EOF };
