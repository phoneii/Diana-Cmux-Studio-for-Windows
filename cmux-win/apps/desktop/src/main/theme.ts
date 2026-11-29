/**
 * Theme engine wiring (main side).
 *
 * Main resolves the appearance because @cmux-win/ghostty-theme reads files
 * (user ghostty config + bundled theme catalog) — the sandboxed renderer never
 * touches node:fs. The renderer receives a plain ThemePayload (Appearance +
 * xterm ITheme + CSS custom properties) via `term:theme` pushes and the
 * `term:get-theme` invoke.
 *
 * Sources, in resolution order (see resolveAppearance):
 *   1. Built-in cmux-look defaults (Apple System Colors / … Light).
 *   2. `theme` directive from the user's ghostty config, loaded from the
 *      bundled theme catalog (dev: <repo>/Resources/ghostty/themes; packaged:
 *      process.resourcesPath/ghostty-themes).
 *   3. Explicit config color/font overrides.
 *
 * systemDark comes from nativeTheme.shouldUseDarkColors; an OS scheme change
 * (nativeTheme 'updated') re-resolves and re-pushes to the renderer.
 */
import { app, nativeTheme } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  resolveAppearance,
  toCssVariables,
  toXtermTheme,
} from "@cmux-win/ghostty-theme";
import type { ThemePayload } from "../shared/ipc";

/** User ghostty config path: ~/.config/ghostty/config (XDG override honored).
 *  On win32 homedir() is %USERPROFILE%, so the same expression covers
 *  %USERPROFILE%\.config\ghostty\config. */
function ghosttyConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  const base = xdg && xdg.trim() !== "" ? xdg : join(homedir(), ".config");
  return join(base, "ghostty", "config");
}

function readGhosttyConfig(): string | undefined {
  try {
    const p = ghosttyConfigPath();
    if (existsSync(p)) return readFileSync(p, "utf-8");
  } catch {
    // unreadable config → built-in defaults
  }
  return undefined;
}

/**
 * Locate the bundled Ghostty theme catalog.
 *
 * Packaged: electron-builder copies it to process.resourcesPath/ghostty-themes
 * (see electron-builder.yml extraResources).
 *
 * Dev: the upstream repo's Resources/ghostty/themes — nominally
 * ../../../Resources/ghostty/themes from apps/desktop, but resolved robustly
 * by walking up from the app path until a directory containing
 * Resources/ghostty/themes is found (survives dist/ layout changes).
 */
export function findThemeDir(): string | undefined {
  if (app.isPackaged) {
    const packaged = join(process.resourcesPath, "ghostty-themes");
    return existsSync(packaged) ? packaged : undefined;
  }
  for (const start of [app.getAppPath(), __dirname]) {
    let dir = resolve(start);
    for (let i = 0; i < 8; i += 1) {
      const candidate = join(dir, "Resources", "ghostty", "themes");
      if (existsSync(candidate)) return candidate;
      const parent = resolve(dir, "..");
      if (parent === dir) break;
      dir = parent;
    }
  }
  return undefined;
}

export type ThemeListener = (payload: ThemePayload) => void;

/** cmux.json overrides that steer theme resolution (M7). */
export interface ThemeConfigOverrides {
  /** app.theme — a bundled theme name (overrides the ghostty config directive). */
  theme?: string | null;
  /** terminal.fontFamily override. */
  fontFamily?: string | null;
  /** terminal.fontSize override. */
  fontSize?: number | null;
}

export class ThemeService {
  private payload: ThemePayload;
  private readonly themeDir: string | undefined;
  private overrides: ThemeConfigOverrides = {};

  constructor(private readonly onChange: ThemeListener) {
    // CWINMUX_THEME=dark|light pins the scheme regardless of the OS setting
    // (deterministic e2e + user preference until the M7 settings UI). Any
    // other value (or unset) keeps the OS-driven "system" source.
    const forced = process.env.CWINMUX_THEME;
    if (forced === "dark" || forced === "light") {
      nativeTheme.themeSource = forced;
    } else nativeTheme.themeSource = "dark";
    this.themeDir = findThemeDir();
    if (!this.themeDir) {
      console.warn("[cmux-win] ghostty theme catalog not found; built-in defaults only");
    } else {
      console.log(`[cmux-win] ghostty theme catalog: ${this.themeDir}`);
    }
    this.payload = this.resolve();
    console.log(
      `[cmux-win] theme resolved: ${this.payload.appearance.name} (${this.payload.appearance.type})`,
    );
    // Re-resolve + re-push when the OS scheme flips.
    nativeTheme.on("updated", () => {
      const next = this.resolve();
      if (next.appearance.background === this.payload.appearance.background &&
          next.appearance.name === this.payload.appearance.name &&
          next.appearance.type === this.payload.appearance.type) {
        return; // no visible change
      }
      this.payload = next;
      console.log(
        `[cmux-win] theme updated: ${next.appearance.name} (${next.appearance.type})`,
      );
      this.onChange(next);
    });
  }

  current(): ThemePayload {
    return this.payload;
  }

  /**
   * M7: apply cmux.json theme/font overrides and re-push if the appearance
   * actually changed (diffed, so an unrelated config reload causes no churn).
   */
  applyConfig(overrides: ThemeConfigOverrides): void {
    this.overrides = overrides;
    const next = this.resolve();
    if (
      next.appearance.name === this.payload.appearance.name &&
      next.appearance.background === this.payload.appearance.background &&
      next.appearance.type === this.payload.appearance.type &&
      next.appearance.fontFamily === this.payload.appearance.fontFamily &&
      next.appearance.fontSize === this.payload.appearance.fontSize
    ) {
      return;
    }
    this.payload = next;
    console.log(`[cmux-win] theme applied from config: ${next.appearance.name}`);
    this.onChange(next);
  }

  private resolve(): ThemePayload {
    const opts: Parameters<typeof resolveAppearance>[0] = {
      systemDark: nativeTheme.shouldUseDarkColors,
    };
    const configText = readGhosttyConfig();
    opts.configText = configText ?? "background = #101216\nforeground = #d4d4d4";
    if (this.themeDir !== undefined) opts.themeDir = this.themeDir;
    if (this.overrides.theme != null && this.overrides.theme !== "") {
      opts.themeName = this.overrides.theme;
    }
    if (this.overrides.fontFamily != null) opts.fontFamilyOverride = this.overrides.fontFamily;
    if (this.overrides.fontSize != null) opts.fontSizeOverride = this.overrides.fontSize;
    const appearance = resolveAppearance(opts);
    return {
      appearance,
      xtermTheme: toXtermTheme(appearance),
      cssVars: toCssVariables(appearance),
    };
  }
}
