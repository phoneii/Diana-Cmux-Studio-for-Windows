/**
 * @cmux-win/ghostty-theme — Ghostty theme engine for cmux-win.
 *
 * Reproduces stock cmux's out-of-box terminal look (the built-in defaults),
 * parses Ghostty config + theme files for dotfiles users, enumerates the bundled
 * `Resources/ghostty/themes` catalog, and emits @xterm/xterm ITheme + CSS
 * variables for the terminal and reused web panels.
 *
 * Contains ports from upstream cmux `webviews/src/appearance.ts` (GPL-3.0, same
 * repo) and from wmux (MIT). See ATTRIBUTION.md / THIRD_PARTY_NOTICES.md.
 */

export type {
  Appearance,
  GhosttyConfig,
  Theme,
  ThemeCatalogEntry,
  XtermTheme,
} from "./types.js";

export {
  AA_BODY,
  AA_LARGE,
  contrastRatio,
  contrastRatioHex,
  isLight,
  luminanceOf,
  meetsContrast,
  nearestSafeLightness,
  normalizeHex,
  parseHexColor,
  readableColor,
  relativeLuminance,
  shiftLightness,
  toHex,
} from "./color.js";
export type { RGBColor, SafeLightnessResult } from "./color.js";

export { parseGhosttyTheme, parsePaletteEntry } from "./theme.js";
export {
  parseGhosttyConfig,
  resolveThemeName,
  splitThemeDirective,
} from "./config.js";

export {
  CWINMUX_DEFAULT_DARK,
  CWINMUX_DEFAULT_DARK_THEME_NAME,
  CWINMUX_DEFAULT_FONT_FAMILY,
  CWINMUX_DEFAULT_FONT_SIZE,
  CWINMUX_DEFAULT_LIGHT,
  CWINMUX_DEFAULT_LIGHT_THEME_NAME,
  defaultTheme,
} from "./defaults.js";

export { listThemes, loadThemeByName } from "./catalog.js";
export { resolveAppearance } from "./resolve.js";
export type { ResolveOptions } from "./resolve.js";
export { toCssVariables, toXtermTheme } from "./output.js";
