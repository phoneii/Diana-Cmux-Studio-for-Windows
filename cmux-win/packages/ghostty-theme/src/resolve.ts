/**
 * Appearance resolution: default → named theme → config overrides.
 *
 * Precedence (lowest to highest):
 *   1. Built-in cmux-look default for the active color scheme
 *      (CWINMUX_DEFAULT_LIGHT / CWINMUX_DEFAULT_DARK).
 *   2. The named theme from the config `theme` directive, resolved for the
 *      active scheme (`light:/dark:` split) and loaded from `themeDir`.
 *   3. Explicit per-color config overrides (background, foreground, cursor,
 *      selection, palette entries) and font/opacity directives.
 *
 * A contrast safety pass (ported from appearance.ts `readableColor`) then nudges
 * foreground and selection-foreground so they stay legible against their
 * backgrounds. Any parse failure or missing theme falls back to the built-in
 * default — the terminal is never left unthemed.
 */

import { colorString, isLight, readableColor } from "./color.js";
import { loadThemeByName } from "./catalog.js";
import { parseGhosttyConfig, resolveThemeName } from "./config.js";
import {
  CWINMUX_DEFAULT_FONT_FAMILY,
  CWINMUX_DEFAULT_FONT_SIZE,
  defaultTheme,
} from "./defaults.js";
import type { Appearance, GhosttyConfig, Theme } from "./types.js";

export interface ResolveOptions {
  /** Raw contents of the user's `~/.config/ghostty/config`, if any. */
  configText?: string;
  /** Directory holding the bundled Ghostty theme catalog. */
  themeDir?: string;
  /** Whether the OS reports a dark color scheme. */
  systemDark: boolean;
  /**
   * Explicit theme name from cmux.json `app.theme`. When set (and resolvable in
   * `themeDir`) it takes precedence over the ghostty config `theme` directive.
   */
  themeName?: string;
  /** cmux.json `terminal.fontFamily` override (highest precedence). */
  fontFamilyOverride?: string | null;
  /** cmux.json `terminal.fontSize` override (highest precedence). */
  fontSizeOverride?: number | null;
}

/** Fill any empty palette slots from a base palette (then hard defaults). */
function mergePalette(base: string[], override: string[]): string[] {
  const out: string[] = new Array(16);
  for (let i = 0; i < 16; i += 1) {
    const o = override[i];
    const b = base[i];
    out[i] = o && o !== "" ? o : b && b !== "" ? b : i < 8 ? "#000000" : "#ffffff";
  }
  return out;
}

/** Layer a parsed named `Theme` over the built-in default of the same scheme. */
function baseFromTheme(fallback: Theme, named: Theme | null): Theme {
  if (!named) {
    return fallback;
  }
  const merged: Theme = {
    name: named.name,
    background: named.background || fallback.background,
    foreground: named.foreground || fallback.foreground,
    cursor: named.cursor || fallback.cursor,
    palette: mergePalette(fallback.palette, named.palette),
  };
  merged.cursorText = named.cursorText ?? fallback.cursorText;
  merged.selectionBackground =
    named.selectionBackground ?? fallback.selectionBackground;
  merged.selectionForeground =
    named.selectionForeground ?? fallback.selectionForeground;
  return merged;
}

/**
 * Resolve a fully populated `Appearance` from optional config text, a theme
 * catalog directory, and the system color scheme.
 */
export function resolveAppearance(options: ResolveOptions): Appearance {
  const { configText, themeDir, systemDark } = options;
  const fallback = defaultTheme(systemDark);

  let config: GhosttyConfig | undefined;
  if (typeof configText === "string" && configText.trim() !== "") {
    try {
      config = parseGhosttyConfig(configText);
    } catch {
      config = undefined;
    }
  }

  // 2. Named theme: cmux.json app.theme override wins over the ghostty config
  //    `theme` directive; both resolve for the active scheme against themeDir.
  let named: Theme | null = null;
  if (themeDir) {
    const override = options.themeName?.trim();
    const rawName = override && override.length > 0 ? override : config?.theme;
    if (rawName) {
      const themeName = resolveThemeName(rawName, systemDark);
      if (themeName) {
        try {
          named = loadThemeByName(themeDir, themeName);
        } catch {
          named = null;
        }
      }
    }
  }

  const base = baseFromTheme(fallback, named);

  // 3. Config color overrides layered on top of the base theme.
  const palette = base.palette.slice();
  if (config) {
    for (const [idx, hex] of Object.entries(config.palette)) {
      const i = Number(idx);
      if (i >= 0 && i <= 15) {
        palette[i] = hex;
      }
    }
  }

  const background = config?.background ?? base.background;
  const cursor = config?.cursorColor ?? base.cursor;
  const cursorText = config?.cursorText ?? base.cursorText;

  const rawForeground = config?.foreground ?? base.foreground;
  const selectionBackground = colorString(
    config?.selectionBackground ?? base.selectionBackground,
    background,
  );
  const rawSelectionForeground = colorString(
    config?.selectionForeground ?? base.selectionForeground,
    rawForeground,
  );

  // Contrast safety (appearance.ts readableColor): keep text legible.
  const foreground = readableColor(rawForeground, background, rawForeground);
  const selectionForeground = readableColor(
    rawSelectionForeground,
    selectionBackground,
    rawSelectionForeground,
  );

  const appearance: Appearance = {
    name: named?.name ?? base.name,
    type: isLight(background) ? "light" : "dark",
    background,
    foreground,
    cursor,
    selectionBackground,
    selectionForeground,
    palette: mergePalette(palette, palette),
    fontFamily:
      options.fontFamilyOverride && options.fontFamilyOverride.trim() !== ""
        ? options.fontFamilyOverride
        : config?.fontFamily ?? CWINMUX_DEFAULT_FONT_FAMILY,
    fontSize:
      typeof options.fontSizeOverride === "number" && options.fontSizeOverride > 0
        ? options.fontSizeOverride
        : config?.fontSize ?? CWINMUX_DEFAULT_FONT_SIZE,
    backgroundOpacity: config?.backgroundOpacity ?? 1,
  };
  if (cursorText) {
    appearance.cursorText = cursorText;
  }
  return appearance;
}
