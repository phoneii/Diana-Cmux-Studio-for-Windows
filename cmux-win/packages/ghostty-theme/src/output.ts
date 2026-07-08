/**
 * Output adapters: resolved `Appearance` → @xterm/xterm `ITheme` and CSS vars.
 *
 * `toXtermTheme` emits a plain object structurally compatible with
 * `@xterm/xterm`'s `ITheme` (no runtime dependency on xterm).
 *
 * `toCssVariables` follows the CSS custom-property conventions in upstream cmux
 * `webviews/src/appearance.ts` so the reused diff/markdown/agent web panels can
 * consume the same variables. It emits the terminal color set plus the
 * diff-viewer semantic add/delete colors, which appearance.ts derives from
 * palette slots 10/2 (green → additions) and 9/1 (red → deletions) with a
 * contrast fallback.
 */

import { AA_BODY, meetsContrast, readableColor } from "./color.js";
import type { Appearance, XtermTheme } from "./types.js";

/** Convert a resolved appearance to an @xterm/xterm ITheme-shaped object. */
export function toXtermTheme(appearance: Appearance): XtermTheme {
  const p = appearance.palette;
  const theme: XtermTheme = {
    background: appearance.background,
    foreground: appearance.foreground,
    cursor: appearance.cursor,
    selectionBackground: appearance.selectionBackground,
    black: p[0]!,
    red: p[1]!,
    green: p[2]!,
    yellow: p[3]!,
    blue: p[4]!,
    magenta: p[5]!,
    cyan: p[6]!,
    white: p[7]!,
    brightBlack: p[8]!,
    brightRed: p[9]!,
    brightGreen: p[10]!,
    brightYellow: p[11]!,
    brightBlue: p[12]!,
    brightMagenta: p[13]!,
    brightCyan: p[14]!,
    brightWhite: p[15]!,
  };
  if (appearance.cursorText) {
    theme.cursorAccent = appearance.cursorText;
  }
  if (appearance.selectionForeground) {
    theme.selectionForeground = appearance.selectionForeground;
  }
  return theme;
}

/**
 * Pick a semantic (addition/deletion) color from the palette, preferring the
 * first candidate slot that clears AA-body contrast against the background,
 * else the fallback, else a readable auto color. Mirrors appearance.ts
 * `semanticPaletteColor`.
 */
function semanticPaletteColor(
  appearance: Appearance,
  paletteKeys: number[],
  fallback: string,
): string {
  const candidate = paletteKeys
    .map((k) => appearance.palette[k])
    .find((v) => typeof v === "string" && v.trim() !== "");
  if (meetsContrast(candidate, appearance.background, AA_BODY)) {
    return candidate ?? fallback;
  }
  if (meetsContrast(fallback, appearance.background, AA_BODY)) {
    return fallback;
  }
  return readableColor(candidate, appearance.background, fallback);
}

/**
 * Convert a resolved appearance to a flat `Record<string, string>` of CSS custom
 * properties. Variable names follow appearance.ts conventions (`--cmux-*`).
 */
export function toCssVariables(appearance: Appearance): Record<string, string> {
  const vars: Record<string, string> = {
    "--cmux-terminal-bg": appearance.background,
    "--cmux-terminal-fg": appearance.foreground,
    "--cmux-terminal-cursor": appearance.cursor,
    "--cmux-terminal-selection-bg": appearance.selectionBackground,
    "--cmux-terminal-selection-fg": appearance.selectionForeground,
    "--cmux-terminal-background-opacity": String(appearance.backgroundOpacity),
    "--cmux-terminal-font-family": appearance.fontFamily,
    "--cmux-terminal-font-size": `${appearance.fontSize}px`,
    // Diff-viewer semantic colors (appearance.ts conventions).
    "--cmux-diff-bg": appearance.background,
    "--cmux-diff-fg": appearance.foreground,
    "--cmux-diff-selection-bg": appearance.selectionBackground,
    "--cmux-diff-addition-fg": semanticPaletteColor(
      appearance,
      [10, 2],
      appearance.type === "light" ? "#257a3e" : "#8fd88f",
    ),
    "--cmux-diff-deletion-fg": semanticPaletteColor(
      appearance,
      [9, 1],
      appearance.type === "light" ? "#b42318" : "#ff8a80",
    ),
  };
  if (appearance.cursorText) {
    vars["--cmux-terminal-cursor-text"] = appearance.cursorText;
  }
  appearance.palette.forEach((hex, i) => {
    vars[`--cmux-terminal-palette-${i}`] = hex;
  });
  return vars;
}
