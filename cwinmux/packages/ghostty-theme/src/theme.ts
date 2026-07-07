/**
 * Ghostty theme-file parser.
 *
 * Ghostty theme files are line-oriented `key = value` pairs. Palette entries use
 * a nested form `palette = N=#rrggbb` (or `palette = N=rrggbb`). The parser is
 * tolerant: blank lines, `#` comments, unknown keys, a UTF-8 BOM, and missing
 * keys are all accepted. Values may be optionally quoted.
 *
 * The line/`=`/palette handling mirrors upstream cmux
 * `CmuxTerminalCore/Config/GhosttyConfig.swift` (`parse`), and the general
 * shape is informed by wmux (amirlehmam) `theme-loader.parseThemeFileContent`
 * (MIT — see ATTRIBUTION.md).
 */

import { normalizeHex } from "./color.js";
import type { Theme } from "./types.js";

interface ParsedLine {
  key: string;
  value: string;
}

function parseLine(rawLine: string): ParsedLine | null {
  let line = rawLine.trim();
  if (line.startsWith("﻿")) {
    line = line.slice(1).trim();
  }
  if (line === "" || line.startsWith("#")) {
    return null;
  }
  const eq = line.indexOf("=");
  if (eq === -1) {
    return null;
  }
  const key = line.slice(0, eq).trim();
  let value = line.slice(eq + 1).trim();
  // Strip a single layer of surrounding double quotes.
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    value = value.slice(1, -1);
  }
  return { key, value };
}

/** Parse a `palette = N=#rrggbb` value into `[index, hex]`, or null. */
export function parsePaletteEntry(value: string): [number, string] | null {
  const inner = value.indexOf("=");
  if (inner === -1) {
    return null;
  }
  const index = Number.parseInt(value.slice(0, inner).trim(), 10);
  if (!Number.isInteger(index) || index < 0 || index > 15) {
    return null;
  }
  const hex = normalizeHex(value.slice(inner + 1));
  if (!hex) {
    return null;
  }
  return [index, hex];
}

/**
 * Parse a Ghostty theme file into a `Theme`. Returns null when neither a
 * background nor a foreground color can be found (i.e. the text is not a
 * recognizable theme).
 */
export function parseGhosttyTheme(text: string, name = ""): Theme | null {
  const palette: string[] = new Array(16).fill("");
  const values: Record<string, string> = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const parsed = parseLine(rawLine);
    if (!parsed) {
      continue;
    }
    if (parsed.key === "palette") {
      const entry = parsePaletteEntry(parsed.value);
      if (entry) {
        palette[entry[0]] = entry[1];
      }
      continue;
    }
    // last-wins for non-palette keys
    values[parsed.key] = parsed.value;
  }

  const background = normalizeHex(values["background"]);
  const foreground = normalizeHex(values["foreground"]);
  if (!background && !foreground) {
    return null;
  }

  const resolvedBackground = background ?? "#000000";
  const resolvedForeground = foreground ?? "#ffffff";
  const cursor =
    normalizeHex(values["cursor-color"]) ??
    normalizeHex(values["cursor"]) ??
    resolvedForeground;

  const theme: Theme = {
    name,
    background: resolvedBackground,
    foreground: resolvedForeground,
    cursor,
    palette,
  };

  const cursorText = normalizeHex(values["cursor-text"]);
  if (cursorText) {
    theme.cursorText = cursorText;
  }
  const selectionBackground = normalizeHex(values["selection-background"]);
  if (selectionBackground) {
    theme.selectionBackground = selectionBackground;
  }
  const selectionForeground = normalizeHex(values["selection-foreground"]);
  if (selectionForeground) {
    theme.selectionForeground = selectionForeground;
  }

  return theme;
}
