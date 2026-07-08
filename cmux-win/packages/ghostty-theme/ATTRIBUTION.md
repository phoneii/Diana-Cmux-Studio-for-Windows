# Attribution — @cmux-win/ghostty-theme

This package is part of cmux-win (a GPL-3.0 fork of manaflow-ai/cmux). It adapts
code from two sources.

## Upstream cmux (GPL-3.0 — same repository)

The color-contrast and appearance-resolution logic is ported from upstream cmux
`webviews/src/appearance.ts` (manaflow-ai/cmux, pinned at `bd0b24b`). Because
cmux and cmux-win share the GPL-3.0 license, no third-party notice is required;
the port origin is recorded here and in the affected file headers.

Ported concepts:

- `readableColor`, `contrastRatio`, `relativeLuminance`, `parseHexColor`,
  `meetsContrast`, `semanticPaletteColor` (diff addition/deletion palette
  selection), and the `--cmux-*` CSS-variable naming conventions.
  → `src/color.ts`, `src/output.ts`.
- The `theme` directive `light:X,dark:Y` split-syntax resolution and the
  `key = value` / `palette = N=#hex` config/theme line handling mirror
  `CmuxTerminalCore/Config/GhosttyConfig.swift`. The built-in default themes are
  copied from `Resources/ghostty/themes/Apple System Colors` and
  `Apple System Colors Light` (cmux's `cmuxDefaultDarkThemeName` /
  `cmuxDefaultLightThemeName`). → `src/config.ts`, `src/theme.ts`, `src/defaults.ts`.

## wmux (MIT) — learning-corpus ports

The following files adapt MIT-licensed code from the wmux reimplementations.
Each adapting file carries a header comment naming its origin; the full MIT
copyright notices live in the repository-root `THIRD_PARTY_NOTICES.md`.

### wmux (amirlehmam) — https://github.com/amirlehmam/wmux (MIT)

- `src/main/theme-loader.ts` — Ghostty theme-file parsing
  (`parseThemeFileContent`, bare-hex normalization) and the directory-scan
  structure for enumerating a theme catalog.
  → adapted in `src/theme.ts` and `src/catalog.ts`.

### wmux (openwong2kim) — https://github.com/openwong2kim/wmux (MIT)

- `src/renderer/tailwindPalette.ts` — HSL `shiftLightness`, WCAG `luminance` /
  `getContrastRatio` helpers.
- `src/renderer/contrastSafety.ts` — `nearestSafeLightness` minimum-contrast
  nudge logic and the WCAG AA thresholds (`AA_BODY`, `AA_LARGE`).
  → adapted in `src/color.ts`.

MIT-licensed code was relicensed into this GPL-3.0 project as permitted by the
MIT license; original copyright notices are preserved in `THIRD_PARTY_NOTICES.md`.
