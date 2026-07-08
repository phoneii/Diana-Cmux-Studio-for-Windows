/**
 * Bundled theme-catalog enumeration + name resolution.
 *
 * cmux-win consumes the upstream `Resources/ghostty/themes/` catalog by path
 * (it does not copy the files). `listThemes` enumerates a theme directory and
 * classifies each entry light/dark via background luminance; `loadThemeByName`
 * resolves a single theme by (case-insensitive) name.
 *
 * Directory-scan structure adapted from wmux (amirlehmam)
 * `theme-loader.scanThemesDir` (MIT — see ATTRIBUTION.md).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { isLight } from "./color.js";
import { parseGhosttyTheme } from "./theme.js";
import type { Theme, ThemeCatalogEntry } from "./types.js";

/**
 * Enumerate every parseable theme file in `themeDir`, sorted by name. Each entry
 * carries a light/dark classification derived from its background luminance.
 * Returns an empty array if the directory is missing or unreadable.
 */
export function listThemes(themeDir: string): ThemeCatalogEntry[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(themeDir);
  } catch {
    return [];
  }

  const catalog: ThemeCatalogEntry[] = [];
  for (const entry of entries) {
    const filePath = path.join(themeDir, entry);
    let content: string;
    try {
      if (!fs.statSync(filePath).isFile()) {
        continue;
      }
      content = fs.readFileSync(filePath, "utf-8");
    } catch {
      continue;
    }
    const name = path.parse(entry).name;
    const theme = parseGhosttyTheme(content, name);
    if (!theme) {
      continue;
    }
    catalog.push({
      name,
      path: filePath,
      type: isLight(theme.background) ? "light" : "dark",
      background: theme.background,
    });
  }

  catalog.sort((a, b) => a.name.localeCompare(b.name));
  return catalog;
}

/**
 * Resolve a theme by name from `themeDir`. Tries an exact filename match first,
 * then a case-insensitive match. Returns null when the theme cannot be found or
 * parsed.
 */
export function loadThemeByName(themeDir: string, name: string): Theme | null {
  // Scan the directory so the resolved theme always carries the real on-disk
  // name casing (a case-insensitive filesystem would otherwise let a lowercase
  // lookup path open the file and adopt the caller's casing). Prefer an exact
  // basename match, then fall back to a case-insensitive one.
  let entries: string[];
  try {
    entries = fs.readdirSync(themeDir);
  } catch {
    return null;
  }

  const target = name.toLowerCase();
  let exact: string | undefined;
  let insensitive: string | undefined;
  for (const entry of entries) {
    const base = path.parse(entry).name;
    if (base === name || entry === name) {
      exact = entry;
      break;
    }
    if (!insensitive && (base.toLowerCase() === target || entry.toLowerCase() === target)) {
      insensitive = entry;
    }
  }

  const match = exact ?? insensitive;
  if (!match) {
    return null;
  }
  const filePath = path.join(themeDir, match);
  try {
    if (!fs.statSync(filePath).isFile()) {
      return null;
    }
    return parseGhosttyTheme(fs.readFileSync(filePath, "utf-8"), path.parse(match).name);
  } catch {
    return null;
  }
}
