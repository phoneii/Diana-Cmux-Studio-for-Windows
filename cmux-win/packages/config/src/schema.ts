/**
 * cmux-win resolved-config schema.
 *
 * `cmux.json` is a superset (many keys apply to features not yet implemented on
 * Windows — Cloud VM, teams, auto-naming, upload commands…). This schema
 * resolves only the keys M7 wires to live behavior, with cmux-compatible names
 * and defaults, and tolerantly ignores everything else so a cmux.json authored
 * on macOS still parses. See docs/configuration.md and docs/notifications.md.
 */
import { getRawByPath, isJsonObject, type JsonObject, type JsonValue } from "./json.js";

/** The subset of cmux.json cmux-win resolves to live behavior (M7). */
export interface CmuxWinConfig {
  /** Divider color between panes; `#RRGGBB` or null (built-in). */
  paneBorderColor: string | null;
  /** Focused-pane border color; `#RRGGBB` or null (built-in accent). */
  activePaneBorderColor: string | null;
  app: {
    /** Keep running in the tray when the last window closes. Default false. */
    closeToTray: boolean;
    /** Move a Claude chat to an account with room when its account hits a limit. Default true. */
    autoFailover: boolean;
    /** Minutes an idle Claude pane waits before it is put to sleep to free RAM. 0 = never. Default 30. */
    sleepIdleMinutes: number;
    /** Ghostty theme name override (bypasses OS/ghostty config). null = auto. */
    theme: string | null;
  };
  session: {
    /** Restore the previous layout on launch. Default true (cmux parity). */
    restoreOnLaunch: boolean;
  };
  sidebar: {
    /** Default sidebar width in px; clamped 180..600. Default 240. */
    defaultWidth: number;
  };
  terminal: {
    /** Terminal font family override (empty = theme/default). */
    fontFamily: string | null;
    /** Terminal font size in px (null = default). */
    fontSize: number | null;
    /** Scrollback lines (null = xterm default). */
    scrollback: number | null;
  };
  notifications: {
    /** Auto-withdraw only the exact focused surface. Default false. */
    suppressOnlyFocusedSurface: boolean;
  };
  wsl: {
    /** Preferred default WSL distro for new WSL workspaces. null = system default. */
    defaultDistro: string | null;
  };
  /**
   * Raw `shortcuts.bindings` map (actionId → cmux-syntax chord value). Passed
   * through untyped; @cmux-win/keybindings parses each value. `{}` = no
   * overrides (Windows defaults apply).
   */
  shortcutBindings: Record<string, JsonValue>;
}

export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 600;
export const DEFAULT_SIDEBAR_WIDTH = 240;

export const DEFAULT_CONFIG: CmuxWinConfig = {
  paneBorderColor: null,
  activePaneBorderColor: null,
  app: { closeToTray: false, autoFailover: true, sleepIdleMinutes: 30, theme: null },
  session: { restoreOnLaunch: true },
  sidebar: { defaultWidth: DEFAULT_SIDEBAR_WIDTH },
  terminal: { fontFamily: null, fontSize: null, scrollback: null },
  notifications: { suppressOnlyFocusedSurface: false },
  wsl: { defaultDistro: null },
  shortcutBindings: {},
};

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function asHex(value: JsonValue | undefined): string | null {
  return typeof value === "string" && HEX_RE.test(value.trim()) ? value.trim() : null;
}

function asBool(value: JsonValue | undefined, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asString(value: JsonValue | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNumber(value: JsonValue | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function clampWidth(value: number): number {
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, Math.round(value)));
}

/** Resolves a raw parsed cmux.json (any shape) to the typed CmuxWinConfig. */
export function resolveConfig(raw: unknown): CmuxWinConfig {
  const root: JsonObject = isJsonObject(raw) ? raw : {};
  const get = (path: string[]): JsonValue | undefined => getRawByPath(root, path);

  const width = asNumber(get(["sidebar", "defaultWidth"]));

  const bindingsRaw = get(["shortcuts", "bindings"]);
  const shortcutBindings: Record<string, JsonValue> = {};
  if (isJsonObject(bindingsRaw)) {
    for (const [k, v] of Object.entries(bindingsRaw)) shortcutBindings[k] = v;
  }

  return {
    paneBorderColor: asHex(get(["paneBorderColor"])),
    activePaneBorderColor: asHex(get(["activePaneBorderColor"])),
    app: {
      closeToTray: asBool(get(["app", "closeToTray"]), DEFAULT_CONFIG.app.closeToTray),
      autoFailover: asBool(get(["app", "autoFailover"]), DEFAULT_CONFIG.app.autoFailover),
      sleepIdleMinutes: Math.max(0, asNumber(get(["app", "sleepIdleMinutes"])) ?? DEFAULT_CONFIG.app.sleepIdleMinutes),
      theme: asString(get(["app", "theme"])) ?? asString(get(["theme"])),
    },
    session: {
      restoreOnLaunch: asBool(
        get(["session", "restoreOnLaunch"]),
        DEFAULT_CONFIG.session.restoreOnLaunch,
      ),
    },
    sidebar: {
      defaultWidth: width === null ? DEFAULT_SIDEBAR_WIDTH : clampWidth(width),
    },
    terminal: {
      fontFamily: asString(get(["terminal", "fontFamily"])),
      fontSize: asNumber(get(["terminal", "fontSize"])),
      scrollback: asNumber(get(["terminal", "scrollback"])),
    },
    notifications: {
      suppressOnlyFocusedSurface: asBool(
        get(["notifications", "suppressOnlyFocusedSurface"]),
        DEFAULT_CONFIG.notifications.suppressOnlyFocusedSurface,
      ),
    },
    wsl: {
      defaultDistro: asString(get(["wsl", "defaultDistro"])),
    },
    shortcutBindings,
  };
}

/** Deep structural equality for two resolved configs (drives the reload diff). */
export function configsEqual(a: CmuxWinConfig, b: CmuxWinConfig): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Returns the top-level sections whose resolved value changed between a and b. */
export function changedSections(a: CmuxWinConfig, b: CmuxWinConfig): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof CmuxWinConfig>;
  const changed: string[] = [];
  for (const key of keys) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) changed.push(key);
  }
  return changed;
}
