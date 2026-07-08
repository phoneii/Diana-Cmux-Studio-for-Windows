/**
 * The built-in cmux-win default themes — what stock cmux looks like out of the
 * box on a machine with no Ghostty config.
 *
 * Derivation (documented per M1 requirements):
 *   Upstream cmux picks its fresh-install terminal theme by name in
 *   `CmuxTerminalCore/Config/GhosttyConfig.swift`:
 *       cmuxDefaultLightThemeName = "Apple System Colors Light"
 *       cmuxDefaultDarkThemeName  = "Apple System Colors"
 *   Those names resolve to the bundled theme files in
 *   `Resources/ghostty/themes/`. The palettes and chrome colors below are copied
 *   verbatim from those two files, so the out-of-box cmux-win terminal reproduces
 *   the exact stock cmux appearance without needing the theme directory present
 *   at runtime.
 *
 *   The web-panel fallback in upstream `webviews/src/appearance.ts` uses simpler
 *   pure #000000/#ffffff backgrounds with the SAME selection colors
 *   (dark selection #3f638b, light selection #abd8ff) — confirming these two
 *   theme files are the canonical source. We follow the theme files for the
 *   terminal surface (bg #1e1e1e dark / #feffff light) because that is what the
 *   Ghostty terminal itself renders in cmux; appearance.ts's #000/#fff is only
 *   the diff-viewer web panel's base blend color.
 */

import type { Theme } from "./types.js";

/**
 * "Apple System Colors" — cmux's stock DARK terminal theme.
 * Copied from Resources/ghostty/themes/Apple System Colors.
 */
export const CWINMUX_DEFAULT_DARK: Theme = {
  name: "Apple System Colors",
  background: "#1e1e1e",
  foreground: "#ffffff",
  cursor: "#98989d",
  cursorText: "#ffffff",
  selectionBackground: "#3f638b",
  selectionForeground: "#ffffff",
  palette: [
    "#1a1a1a", // 0  black
    "#cc372e", // 1  red
    "#26a439", // 2  green
    "#cdac08", // 3  yellow
    "#0869cb", // 4  blue
    "#9647bf", // 5  magenta
    "#479ec2", // 6  cyan
    "#98989d", // 7  white
    "#464646", // 8  bright black
    "#ff453a", // 9  bright red
    "#32d74b", // 10 bright green
    "#ffd60a", // 11 bright yellow
    "#0a84ff", // 12 bright blue
    "#bf5af2", // 13 bright magenta
    "#76d6ff", // 14 bright cyan
    "#ffffff", // 15 bright white
  ],
};

/**
 * "Apple System Colors Light" — cmux's stock LIGHT terminal theme.
 * Copied from Resources/ghostty/themes/Apple System Colors Light.
 */
export const CWINMUX_DEFAULT_LIGHT: Theme = {
  name: "Apple System Colors Light",
  background: "#feffff",
  foreground: "#000000",
  cursor: "#98989d",
  cursorText: "#ffffff",
  selectionBackground: "#abd8ff",
  selectionForeground: "#000000",
  palette: [
    "#1a1a1a", // 0  black
    "#cc372e", // 1  red
    "#26a439", // 2  green
    "#cdac08", // 3  yellow
    "#0869cb", // 4  blue
    "#9647bf", // 5  magenta
    "#479ec2", // 6  cyan
    "#98989d", // 7  white
    "#464646", // 8  bright black
    "#ff453a", // 9  bright red
    "#32d74b", // 10 bright green
    "#e5bc00", // 11 bright yellow
    "#0a84ff", // 12 bright blue
    "#bf5af2", // 13 bright magenta
    "#69c9f2", // 14 bright cyan
    "#ffffff", // 15 bright white
  ],
};

/** The catalog names cmux uses for its stock light/dark themes. */
export const CWINMUX_DEFAULT_LIGHT_THEME_NAME = "Apple System Colors Light";
export const CWINMUX_DEFAULT_DARK_THEME_NAME = "Apple System Colors";

/** cmux's default terminal font family and size (GhosttyConfig.swift defaults). */
export const CWINMUX_DEFAULT_FONT_FAMILY = "Menlo";
export const CWINMUX_DEFAULT_FONT_SIZE = 12;

/** The built-in default theme for the given system color scheme. */
export function defaultTheme(systemDark: boolean): Theme {
  return systemDark ? CWINMUX_DEFAULT_DARK : CWINMUX_DEFAULT_LIGHT;
}
