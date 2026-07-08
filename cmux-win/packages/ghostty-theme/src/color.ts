/**
 * Color math for the cmux-win Ghostty theme engine.
 *
 * The hex parsing, relative-luminance, WCAG contrast-ratio, and `readableColor`
 * routines are ported from upstream cmux `webviews/src/appearance.ts`
 * (manaflow-ai/cmux, GPL-3.0 — same license as this fork, so no separate
 * third-party notice is required; the port origin is recorded here). The
 * `shiftLightness` / `nearestSafeLightness` HSL-nudge helpers are adapted from
 * wmux (openwong2kim) `src/renderer/tailwindPalette.ts` + `contrastSafety.ts`
 * (MIT) — see ATTRIBUTION.md and THIRD_PARTY_NOTICES.md.
 */

export interface RGBColor {
  red: number;
  green: number;
  blue: number;
}

/** WCAG 2.1 thresholds. Body text = 4.5:1; large text / UI elements = 3:1. */
export const AA_BODY = 4.5;
export const AA_LARGE = 3.0;

/**
 * Parse a `#RGB` or `#RRGGBB` hex string (case-insensitive). Also tolerates a
 * bare `RRGGBB` with no leading `#`, matching how some Ghostty theme files (and
 * `palette = N=RRGGBB` lines) omit the hash. Returns null when unparseable.
 */
export function parseHexColor(value: string): RGBColor | null {
  const trimmed = value.trim().replace(/^#/, "");
  const short = trimmed.match(/^([0-9a-f]{3})$/i);
  if (short?.[1]) {
    const hex = short[1];
    return {
      red: Number.parseInt(hex[0]! + hex[0]!, 16),
      green: Number.parseInt(hex[1]! + hex[1]!, 16),
      blue: Number.parseInt(hex[2]! + hex[2]!, 16),
    };
  }
  const long = trimmed.match(/^([0-9a-f]{6})$/i);
  if (!long?.[1]) {
    return null;
  }
  const hex = long[1];
  return {
    red: Number.parseInt(hex.slice(0, 2), 16),
    green: Number.parseInt(hex.slice(2, 4), 16),
    blue: Number.parseInt(hex.slice(4, 6), 16),
  };
}

/** Normalize a color token to `#rrggbb`, or return `null` when unparseable. */
export function normalizeHex(value: string | undefined | null): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const parsed = parseHexColor(value);
  if (!parsed) {
    return null;
  }
  return toHex(parsed);
}

export function toHex(color: RGBColor): string {
  const channel = (c: number) =>
    Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0");
  return `#${channel(color.red)}${channel(color.green)}${channel(color.blue)}`;
}

function luminanceChannel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a parsed color. 0 = black, 1 = white. */
export function relativeLuminance(color: RGBColor): number {
  return (
    0.2126 * luminanceChannel(color.red) +
    0.7152 * luminanceChannel(color.green) +
    0.0722 * luminanceChannel(color.blue)
  );
}

/** Relative luminance of a hex string; unparseable colors read as black (0). */
export function luminanceOf(hex: string): number {
  const parsed = parseHexColor(hex);
  return parsed ? relativeLuminance(parsed) : 0;
}

/** True when the color is closer to white than black (used for light/dark heuristics). */
export function isLight(hex: string): boolean {
  return luminanceOf(hex) > 0.5;
}

/**
 * WCAG contrast ratio between two parsed colors. Order-independent, range
 * 1 (identical) to 21 (black on white). Formula: (Lmax + 0.05) / (Lmin + 0.05).
 */
export function contrastRatio(foreground: RGBColor, background: RGBColor): number {
  const lighter = Math.max(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  const darker = Math.min(
    relativeLuminance(foreground),
    relativeLuminance(background),
  );
  return (lighter + 0.05) / (darker + 0.05);
}

/** Contrast ratio between two hex strings; unparseable inputs return 1. */
export function contrastRatioHex(a: string, b: string): number {
  const pa = parseHexColor(a);
  const pb = parseHexColor(b);
  if (!pa || !pb) {
    return 1;
  }
  return contrastRatio(pa, pb);
}

/**
 * Return `value` if it clears AA-body contrast (4.5:1) against `background`,
 * otherwise the more readable of pure black/white for that background. Ported
 * verbatim in behavior from appearance.ts `readableColor`.
 */
export function readableColor(
  value: string | undefined,
  background: string | undefined,
  fallback: string,
): string {
  const color = colorString(value, fallback);
  const parsedColor = parseHexColor(color);
  const parsedBackground = parseHexColor(colorString(background, "#000000"));
  if (!parsedColor || !parsedBackground) {
    return color;
  }
  if (contrastRatio(parsedColor, parsedBackground) >= AA_BODY) {
    return color;
  }
  const black: RGBColor = { red: 0, green: 0, blue: 0 };
  const white: RGBColor = { red: 255, green: 255, blue: 255 };
  return contrastRatio(black, parsedBackground) >= contrastRatio(white, parsedBackground)
    ? "#000000"
    : "#ffffff";
}

/** True when foreground/background clear `minimumRatio`; unparseable → false. */
export function meetsContrast(
  value: string | undefined,
  background: string | undefined,
  minimumRatio: number,
): boolean {
  const parsedColor = parseHexColor(colorString(value, ""));
  const parsedBackground = parseHexColor(colorString(background, "#000000"));
  return Boolean(
    parsedColor &&
      parsedBackground &&
      contrastRatio(parsedColor, parsedBackground) >= minimumRatio,
  );
}

export function colorString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

// ── HSL nudge helpers (adapted from wmux tailwindPalette.ts / contrastSafety.ts) ──

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rN = r / 255;
  const gN = g / 255;
  const bN = b / 255;
  const max = Math.max(rN, gN, bN);
  const min = Math.min(rN, gN, bN);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  switch (max) {
    case rN:
      h = (gN - bN) / d + (gN < bN ? 6 : 0);
      break;
    case gN:
      h = (bN - rN) / d + 2;
      break;
    default:
      h = (rN - gN) / d + 4;
      break;
  }
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = l * 255;
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tN = t;
    if (tN < 0) tN += 1;
    if (tN > 1) tN -= 1;
    if (tN < 1 / 6) return p + (q - p) * 6 * tN;
    if (tN < 1 / 2) return q;
    if (tN < 2 / 3) return p + (q - p) * (2 / 3 - tN) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hue2rgb(p, q, h + 1 / 3) * 255,
    hue2rgb(p, q, h) * 255,
    hue2rgb(p, q, h - 1 / 3) * 255,
  ];
}

/** Shift HSL lightness by `delta` (0–1 range). Positive = lighter. */
export function shiftLightness(hex: string, delta: number): string {
  const parsed = parseHexColor(hex);
  if (!parsed) {
    return hex;
  }
  const [h, s, l] = rgbToHsl(parsed.red, parsed.green, parsed.blue);
  const [r, g, b] = hslToRgb(h, s, clamp(l + delta, 0, 1));
  return toHex({ red: r, green: g, blue: b });
}

export interface SafeLightnessResult {
  /** A hex that clears `threshold` against `bg`, or null when unreachable. */
  hex: string | null;
  /** The contrast the returned hex achieves (best-effort even when below target). */
  ratio: number;
}

/**
 * Find the nearest lightness-shifted shade of `fg` that clears `threshold`
 * against `bg`. Walks lightness outward (darker on a light bg, lighter on a
 * dark bg) in 1% steps. Returns `{ hex: null }` when no reachable shade passes.
 * Adapted from wmux `contrastSafety.nearestSafeLightness`.
 */
export function nearestSafeLightness(
  fg: string,
  bg: string,
  threshold: number,
): SafeLightnessResult {
  const current = contrastRatioHex(fg, bg);
  if (current >= threshold) {
    return { hex: fg, ratio: current };
  }
  const dir = luminanceOf(bg) > luminanceOf(fg) ? -1 : 1;
  let bestRatio = current;
  for (let step = 0.01; step <= 1.0001; step += 0.01) {
    const candidate = shiftLightness(fg, dir * step);
    const ratio = contrastRatioHex(candidate, bg);
    if (ratio > bestRatio) {
      bestRatio = ratio;
    }
    if (ratio >= threshold) {
      return { hex: candidate, ratio };
    }
  }
  return { hex: null, ratio: bestRatio };
}
