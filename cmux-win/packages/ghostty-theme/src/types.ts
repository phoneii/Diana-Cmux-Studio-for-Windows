/**
 * Shared types for the cmux-win Ghostty theme engine.
 */

/** A parsed Ghostty theme: 16-color ANSI palette plus terminal chrome colors. */
export interface Theme {
  /** Theme name (file basename for catalog themes, or a built-in id). */
  name: string;
  /** Terminal background color (`#rrggbb`). */
  background: string;
  /** Terminal foreground / default text color (`#rrggbb`). */
  foreground: string;
  /** Cursor color (`#rrggbb`). */
  cursor: string;
  /** Cursor text (glyph-under-cursor) color, when the theme sets `cursor-text`. */
  cursorText?: string;
  /** Selection background, when the theme sets `selection-background`. */
  selectionBackground?: string;
  /** Selection foreground, when the theme sets `selection-foreground`. */
  selectionForeground?: string;
  /** The 16-color ANSI palette, index 0..15. Missing slots are empty strings. */
  palette: string[];
}

/**
 * A parsed Ghostty `config` file. Unknown keys are tolerated and preserved in
 * `raw` so downstream consumers can inspect them without the parser failing.
 */
export interface GhosttyConfig {
  /** The raw `theme` directive value, verbatim (may carry `light:X,dark:Y`). */
  theme?: string;
  /** The resolved light-mode theme name, when the directive splits by scheme. */
  themeLight?: string;
  /** The resolved dark-mode theme name, when the directive splits by scheme. */
  themeDark?: string;
  fontFamily?: string;
  fontSize?: number;
  background?: string;
  foreground?: string;
  cursorColor?: string;
  cursorText?: string;
  selectionBackground?: string;
  selectionForeground?: string;
  /** Background opacity clamped to 0..1, when `background-opacity` was set. */
  backgroundOpacity?: number;
  /** Palette overrides keyed by ANSI index (0..15) → `#rrggbb`. */
  palette: Record<number, string>;
  /** Every recognized-or-not `key = value` line, last-wins, verbatim values. */
  raw: Record<string, string>;
}

/** A fully resolved terminal appearance ready to render. */
export interface Appearance {
  /** Resolved theme name (named theme, built-in default, or "custom"). */
  name: string;
  /** Whether the resolved appearance reads as light or dark. */
  type: "light" | "dark";
  background: string;
  foreground: string;
  cursor: string;
  cursorText?: string;
  selectionBackground: string;
  selectionForeground: string;
  /** The 16-color ANSI palette, index 0..15, always fully populated. */
  palette: string[];
  fontFamily: string;
  fontSize: number;
  /** 0..1; 1 = fully opaque. */
  backgroundOpacity: number;
}

/** A catalog entry produced by `listThemes`. */
export interface ThemeCatalogEntry {
  /** Theme name (file basename). */
  name: string;
  /** Absolute path to the theme file. */
  path: string;
  /** Light/dark classification via background luminance. */
  type: "light" | "dark";
  /** The parsed background color used for the light/dark heuristic. */
  background: string;
}

/** An @xterm/xterm `ITheme`-shaped object (structural; no runtime dependency). */
export interface XtermTheme {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent?: string;
  selectionBackground: string;
  selectionForeground?: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}
