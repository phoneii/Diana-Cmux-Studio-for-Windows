/**
 * Chord parsing/formatting in cmux.json-compatible syntax, Electron accelerator
 * conversion, and a KeyboardEvent matcher.
 *
 * The syntax, canonical key tokens, and unbound markers mirror upstream cmux's
 * Swift implementation exactly (`Sources/KeyboardShortcutSettings.swift`,
 * `ShortcutStroke.parseConfig` / `configString`, and
 * `Sources/KeyboardShortcutSettingsFileStore.swift` binding-value parsing) so a
 * cmux.json written by macOS cmux parses identically here and vice versa.
 *
 * One deliberate cmux-win relaxation (documented in KEYBINDINGS.md): a bare
 * F-key (f1..f20) is accepted as a first stroke for any action. cmux requires
 * `allowsBareFirstStroke` for modifier-less strokes to avoid swallowing
 * typeable keys; F-keys never type text, and Windows conventions (F11
 * fullscreen) need them. macOS cmux reading such a value falls back to its
 * default for that action — a graceful degradation, not a parse error for the
 * rest of the file.
 */

/** A single keystroke: canonical cmux key token plus modifier flags. */
export interface Stroke {
  /**
   * Canonical key token, matching cmux's internal representation:
   * lowercase single characters ("a".."z", "0".."9", punctuation), "\r"
   * (return), "\t" (tab), "space", arrow glyphs verbatim, "f1".."f20", and
   * "media.*" tokens.
   */
  key: string;
  /** macOS Command. Never set in Windows chords; kept for config fidelity. */
  command: boolean;
  shift: boolean;
  /** macOS Option == Windows Alt (cmux config tokens "opt"/"alt" are synonyms). */
  option: boolean;
  control: boolean;
}

/** A binding: one stroke, or a two-stroke chord (e.g. `g g`). */
export interface Chord {
  first: Stroke;
  second?: Stroke;
}

export const ARROW_LEFT = "←"; // ←
export const ARROW_RIGHT = "→"; // →
export const ARROW_UP = "↑"; // ↑
export const ARROW_DOWN = "↓"; // ↓

/** cmux.json raw value for a shortcut binding. */
export type ConfigBindingValue =
  | string
  | string[]
  | null
  | {
      first: ConfigStrokeObject | null;
      second?: ConfigStrokeObject | null;
    };

/** Object-form stroke as written by cmux's in-app Settings recorder. */
export interface ConfigStrokeObject {
  key: string;
  command?: boolean;
  shift?: boolean;
  option?: boolean;
  control?: boolean;
  keyCode?: number;
}

const UNBOUND_TOKENS = new Set(["none", "clear", "unbound", "disabled"]);

/** Mirrors `StoredShortcut.isUnboundConfigToken`. */
export function isUnboundConfigToken(rawValue: string): boolean {
  if (rawValue.length === 0) return true;
  if (rawValue === " ") return false;
  const normalized = rawValue.trim().toLowerCase();
  if (normalized.length === 0) return true;
  return UNBOUND_TOKENS.has(normalized);
}

/** Mirrors `ShortcutStroke.parseConfigKeyToken`. */
function parseConfigKeyToken(rawValue: string): string | null {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0) {
    return rawValue === " " ? "space" : null;
  }

  const lowered = trimmed.toLowerCase();
  switch (lowered) {
    case "left":
    case "arrowleft":
    case "leftarrow":
    case ARROW_LEFT:
      return ARROW_LEFT;
    case "right":
    case "arrowright":
    case "rightarrow":
    case ARROW_RIGHT:
      return ARROW_RIGHT;
    case "up":
    case "arrowup":
    case "uparrow":
    case ARROW_UP:
      return ARROW_UP;
    case "down":
    case "arrowdown":
    case "downarrow":
    case ARROW_DOWN:
      return ARROW_DOWN;
    case "tab":
      return "\t";
    case "return":
    case "enter":
    case "↩":
      return "\r";
    case "space":
    case "spacebar":
    case "<space>":
      return "space";
    case "comma":
      return ",";
    case "period":
    case "dot":
      return ".";
    case "slash":
      return "/";
    case "backslash":
      return "\\";
    case "semicolon":
      return ";";
    case "quote":
    case "apostrophe":
      return "'";
    case "backtick":
    case "grave":
      return "`";
    case "minus":
    case "hyphen":
      return "-";
    case "plus":
    case "equals":
      return "=";
    case "volumeup":
    case "mediavolumeup":
    case "media.volumeup":
      return "media.volumeUp";
    case "volumedown":
    case "mediavolumedown":
    case "media.volumedown":
      return "media.volumeDown";
    case "brightnessup":
    case "mediabrightnessup":
    case "media.brightnessup":
      return "media.brightnessUp";
    case "brightnessdown":
    case "mediabrightnessdown":
    case "media.brightnessdown":
      return "media.brightnessDown";
    case "mute":
    case "mediamute":
    case "media.mute":
      return "media.mute";
    case "playpause":
    case "mediaplaypause":
    case "media.playpause":
      return "media.playPause";
    case "nexttrack":
    case "medianext":
    case "media.next":
    case "media.nexttrack":
      return "media.next";
    case "previoustrack":
    case "mediaprevious":
    case "media.previous":
    case "media.previoustrack":
      return "media.previous";
    default: {
      if (lowered.startsWith("f")) {
        const digits = lowered.slice(1);
        if (/^\d+$/.test(digits)) {
          const number = Number.parseInt(digits, 10);
          if (number >= 1 && number <= 20) return `f${number}`;
        }
      }
      if ([...lowered].length !== 1) return null;
      return lowered;
    }
  }
}

/** Mirrors `ShortcutStroke.parseConfig`. Returns null on malformed input. */
export function parseConfigStroke(rawValue: string): Stroke | null {
  if (rawValue.length === 0) return null;

  const rawParts = rawValue.split("+");
  const parts = rawParts.map((part) => part.trim());
  const lastRawPart = rawParts[rawParts.length - 1];
  if (parts.length === 0 || lastRawPart === undefined || lastRawPart.length === 0) {
    return null;
  }

  let command = false;
  let shift = false;
  let option = false;
  let control = false;

  for (const modifier of parts.slice(0, -1)) {
    switch (modifier.toLowerCase()) {
      case "cmd":
      case "command":
      case "⌘":
        command = true;
        break;
      case "shift":
      case "⇧":
        shift = true;
        break;
      case "opt":
      case "option":
      case "alt":
      case "⌥":
        option = true;
        break;
      case "ctrl":
      case "control":
      case "ctl":
      case "⌃":
        control = true;
        break;
      default:
        return null;
    }
  }

  const key = parseConfigKeyToken(lastRawPart);
  if (key === null) return null;
  return { key, command, shift, option, control };
}

function hasAnyModifier(stroke: Stroke): boolean {
  return stroke.command || stroke.shift || stroke.option || stroke.control;
}

function isFunctionKey(key: string): boolean {
  return /^f([1-9]|1\d|20)$/.test(key);
}

/**
 * Whether a first stroke without modifiers is acceptable. Mirrors cmux
 * (`allowBareFirstStroke || modifiers nonempty || key == "space"`), plus the
 * documented cmux-win relaxation for bare F-keys.
 */
function firstStrokeAllowed(stroke: Stroke, allowBareFirstStroke: boolean): boolean {
  return (
    allowBareFirstStroke ||
    hasAnyModifier(stroke) ||
    stroke.key === "space" ||
    isFunctionKey(stroke.key)
  );
}

export interface ParseChordOptions {
  /** Mirrors `Action.allowsBareFirstStroke` (diff-viewer / file-explorer keys). */
  allowBareFirstStroke?: boolean;
}

/**
 * Parses a binding in any cmux.json form: string (`"cmd+shift+t"`), array of
 * 1–2 stroke strings (chord), `null`/unbound token (returns `null` = unbound),
 * or the Settings-recorder object form.
 *
 * Returns `null` for unbound, a `Chord` for a valid binding, and `undefined`
 * for malformed input (mirroring cmux's "ignore invalid binding" path).
 */
export function parseConfigBinding(
  rawValue: ConfigBindingValue | undefined,
  options: ParseChordOptions = {},
): Chord | null | undefined {
  const allowBare = options.allowBareFirstStroke ?? false;

  if (rawValue === null || rawValue === undefined) return null;

  if (typeof rawValue === "string") {
    if (isUnboundConfigToken(rawValue)) return null;
    return parseConfigChordStrokes([rawValue], allowBare);
  }

  if (Array.isArray(rawValue)) {
    if (rawValue.length === 0) return null;
    if (rawValue.length === 1 && typeof rawValue[0] === "string" && isUnboundConfigToken(rawValue[0])) {
      return null;
    }
    return parseConfigChordStrokes(rawValue, allowBare);
  }

  // Object form: { first: { key, command, ... }, second?: { ... } }.
  const firstValue = rawValue.first;
  if (firstValue === null || firstValue === undefined) return undefined;
  const first = parseStrokeObject(firstValue);
  if (first === null) return undefined;
  if (first.key.length === 0) return null; // explicit unbound marker
  if (!firstStrokeAllowed(first, allowBare)) return undefined;
  if (rawValue.second === undefined || rawValue.second === null) {
    return { first };
  }
  const second = parseStrokeObject(rawValue.second);
  // A present-but-malformed second stroke invalidates the whole binding.
  if (second === null) return undefined;
  return { first, second };
}

function parseStrokeObject(object: ConfigStrokeObject): Stroke | null {
  if (typeof object.key !== "string") return null;
  return {
    key: object.key,
    command: object.command ?? false,
    shift: object.shift ?? false,
    option: object.option ?? false,
    control: object.control ?? false,
  };
}

function parseConfigChordStrokes(strokes: string[], allowBare: boolean): Chord | undefined {
  if (strokes.length === 0 || strokes.length > 2) return undefined;
  const parsed = strokes.map((raw) => (typeof raw === "string" ? parseConfigStroke(raw) : null));
  const first = parsed[0];
  if (parsed.some((stroke) => stroke === null) || !first) return undefined;
  if (!firstStrokeAllowed(first, allowBare)) return undefined;
  const second = parsed.length === 2 ? (parsed[1] ?? undefined) : undefined;
  return second ? { first, second } : { first };
}

/** Convenience for authoring: parse a chord literal, throwing on bad input. */
export function chord(spec: string | [string, string]): Chord {
  const parsed = parseConfigBinding(spec, { allowBareFirstStroke: true });
  if (parsed === null || parsed === undefined) {
    throw new Error(`invalid chord literal: ${JSON.stringify(spec)}`);
  }
  return parsed;
}

export type ConfigFormatStyle =
  /** Byte-for-byte what macOS cmux's `configString` emits (cmd,shift,opt,ctrl; "opt"; arrow glyphs). Use when writing cmux.json. */
  | "cmux"
  /** Windows-natural rendering (ctrl,alt,shift; "alt"; "left"/"right"/... words). Use for docs and UI. */
  | "windows";

function formatKeyToken(key: string, style: ConfigFormatStyle): string {
  if (key === "\r") return "return";
  if (key === "\t") return "tab";
  if (style === "windows") {
    switch (key) {
      case ARROW_LEFT:
        return "left";
      case ARROW_RIGHT:
        return "right";
      case ARROW_UP:
        return "up";
      case ARROW_DOWN:
        return "down";
      default:
        return key;
    }
  }
  return key;
}

/**
 * Formats one stroke in cmux.json syntax.
 *
 * `"cmux"` style reproduces Swift `ShortcutStroke.configString()` exactly
 * (modifier order cmd, shift, opt, ctrl — so a Windows Ctrl+Shift chord
 * serializes as `"shift+ctrl+…"`, which macOS cmux parses identically).
 * `"windows"` style emits the conventional ctrl+alt+shift order with `alt`.
 */
export function formatConfigStroke(stroke: Stroke, style: ConfigFormatStyle = "cmux"): string {
  const parts: string[] = [];
  if (style === "cmux") {
    if (stroke.command) parts.push("cmd");
    if (stroke.shift) parts.push("shift");
    if (stroke.option) parts.push("opt");
    if (stroke.control) parts.push("ctrl");
  } else {
    if (stroke.command) parts.push("cmd");
    if (stroke.control) parts.push("ctrl");
    if (stroke.option) parts.push("alt");
    if (stroke.shift) parts.push("shift");
  }
  parts.push(formatKeyToken(stroke.key, style));
  return parts.join("+");
}

/**
 * Formats a binding for cmux.json: a string for single strokes, a 2-element
 * array for chords (matching `shortcutTemplateValue` in
 * `KeyboardShortcutSettingsFileStore+Template.swift`), `""` for unbound.
 */
export function formatConfigBinding(
  binding: Chord | null,
  style: ConfigFormatStyle = "cmux",
): string | [string, string] {
  if (binding === null) return "";
  if (binding.second) {
    return [formatConfigStroke(binding.first, style), formatConfigStroke(binding.second, style)];
  }
  return formatConfigStroke(binding.first, style);
}

// ---------------------------------------------------------------------------
// Electron accelerator conversion
// ---------------------------------------------------------------------------

const ACCELERATOR_KEYS: Record<string, string> = {
  "\r": "Enter",
  "\t": "Tab",
  space: "Space",
  [ARROW_LEFT]: "Left",
  [ARROW_RIGHT]: "Right",
  [ARROW_UP]: "Up",
  [ARROW_DOWN]: "Down",
  "media.volumeUp": "VolumeUp",
  "media.volumeDown": "VolumeDown",
  "media.mute": "VolumeMute",
  "media.playPause": "MediaPlayPause",
  "media.next": "MediaNextTrack",
  "media.previous": "MediaPreviousTrack",
};

/**
 * Converts a binding to an Electron Accelerator string
 * (https://www.electronjs.org/docs/latest/api/accelerator).
 *
 * Two-stroke chords and media-less unbound bindings have no accelerator and
 * return `null`; register those through the KeyboardEvent matcher instead.
 * `command` maps to `Cmd` so a mac-sourced chord stays meaningful, but Windows
 * defaults never set it.
 */
export function toElectronAccelerator(binding: Chord | null): string | null {
  if (binding === null || binding.second) return null;
  const stroke = binding.first;
  const parts: string[] = [];
  if (stroke.control) parts.push("Ctrl");
  if (stroke.command) parts.push("Cmd");
  if (stroke.option) parts.push("Alt");
  if (stroke.shift) parts.push("Shift");

  const mapped = ACCELERATOR_KEYS[stroke.key];
  let key: string;
  if (mapped !== undefined) {
    key = mapped;
  } else if (isFunctionKey(stroke.key)) {
    key = stroke.key.toUpperCase();
  } else if (/^[a-z]$/.test(stroke.key)) {
    key = stroke.key.toUpperCase();
  } else if (stroke.key.startsWith("media.")) {
    return null;
  } else {
    // digits and punctuation are valid accelerator key codes as-is
    key = stroke.key;
  }
  parts.push(key);
  return parts.join("+");
}

// ---------------------------------------------------------------------------
// KeyboardEvent matching
// ---------------------------------------------------------------------------

/** The subset of DOM KeyboardEvent the matcher needs (renderer- and main-process friendly). */
export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const CODE_TO_KEY: Record<string, string> = {
  Enter: "\r",
  NumpadEnter: "\r",
  Tab: "\t",
  Space: "space",
  ArrowLeft: ARROW_LEFT,
  ArrowRight: ARROW_RIGHT,
  ArrowUp: ARROW_UP,
  ArrowDown: ARROW_DOWN,
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
};

/**
 * Normalizes a KeyboardEvent to a canonical cmux key token, or null when the
 * event is not something a binding can reference (modifier-only presses,
 * IME, etc.).
 *
 * `event.code` (physical key) is preferred so Ctrl/Alt/Shift-shifted layouts
 * still match — the Windows-pragmatic equivalent of cmux's
 * `KeyboardLayout.character(forKeyCode:)` matching; `event.key` is the
 * fallback for keys without a stable code mapping.
 */
export function normalizeEventKey(event: KeyEventLike): string | null {
  const code = event.code;
  if (code !== undefined) {
    const mapped = CODE_TO_KEY[code];
    if (mapped !== undefined) return mapped;
    let match = /^Key([A-Z])$/.exec(code);
    if (match?.[1] !== undefined) return match[1].toLowerCase();
    match = /^(?:Digit|Numpad)(\d)$/.exec(code);
    if (match?.[1] !== undefined) return match[1];
    match = /^F([1-9]|1\d|20)$/.exec(code);
    if (match?.[1] !== undefined) return `f${match[1]}`;
  }

  const key = event.key;
  switch (key) {
    case "Enter":
      return "\r";
    case "Tab":
      return "\t";
    case " ":
      return "space";
    case "ArrowLeft":
      return ARROW_LEFT;
    case "ArrowRight":
      return ARROW_RIGHT;
    case "ArrowUp":
      return ARROW_UP;
    case "ArrowDown":
      return ARROW_DOWN;
    case "Escape":
      return "escape";
    default:
      break;
  }
  if (/^[Ff]([1-9]|1\d|20)$/.test(key)) return key.toLowerCase();
  if ([...key].length === 1) return key.toLowerCase();
  return null;
}

function eventMatchesStroke(event: KeyEventLike, key: string | null, stroke: Stroke): boolean {
  if (key === null) return false;
  return (
    key === stroke.key &&
    event.ctrlKey === stroke.control &&
    event.altKey === stroke.option &&
    event.shiftKey === stroke.shift &&
    event.metaKey === stroke.command
  );
}

function eventMatchesNumberedStroke(
  event: KeyEventLike,
  key: string | null,
  stroke: Stroke,
): number | null {
  if (key === null || !/^[1-9]$/.test(key)) return null;
  const modifiersMatch =
    event.ctrlKey === stroke.control &&
    event.altKey === stroke.option &&
    event.shiftKey === stroke.shift &&
    event.metaKey === stroke.command;
  return modifiersMatch ? Number.parseInt(key, 10) : null;
}

/**
 * Shortcut context ids, verbatim from
 * `KeyboardShortcutSettings.Action.ShortcutContext` — plus `commandPalette`,
 * cmux-win's explicit encoding of cmux's palette-owns-keys routing for
 * `commandPaletteNext`/`commandPalettePrevious`.
 */
export type ShortcutContextId =
  | "application"
  | "nonBrowserPanel"
  | "browserPanel"
  | "browserOrFilePreviewTextEditor"
  | "markdownPanel"
  | "rightSidebarFocus"
  | "canvasLayout"
  | "canvasLayoutOutsideFocusedContent"
  | "commandPalette";

/** Focus/context snapshot for one keystroke (mirrors `ShortcutContextKnownKey` atoms). */
export interface MatchContext {
  browserFocus?: boolean;
  markdownFocus?: boolean;
  sidebarFocus?: boolean;
  filePreviewTextEditorFocus?: boolean;
  workspaceCanvasLayout?: boolean;
  commandPaletteVisible?: boolean;
}

/** Mirrors `ShortcutContext.isAvailable` in KeyboardShortcutActionContext.swift. */
export function isContextAvailable(context: ShortcutContextId, state: MatchContext): boolean {
  const browser = state.browserFocus ?? false;
  const markdown = state.markdownFocus ?? false;
  const sidebar = state.sidebarFocus ?? false;
  const filePreview = state.filePreviewTextEditorFocus ?? false;
  const canvas = state.workspaceCanvasLayout ?? false;
  switch (context) {
    case "application":
      return true;
    case "nonBrowserPanel":
      return !browser && !sidebar;
    case "browserPanel":
      return browser;
    case "browserOrFilePreviewTextEditor":
      return browser || filePreview;
    case "markdownPanel":
      return markdown;
    case "rightSidebarFocus":
      return sidebar;
    case "canvasLayout":
      return canvas;
    case "canvasLayoutOutsideFocusedContent":
      return canvas && !browser && !markdown && !filePreview;
    case "commandPalette":
      return state.commandPaletteVisible ?? false;
  }
}

/**
 * Whether two contexts can be active for the same keystroke. Mirrors
 * `ShortcutContext.overlaps` (used by conflict detection), extended with the
 * palette pseudo-context (the palette overlay can be open over anything).
 */
export function contextsOverlap(a: ShortcutContextId, b: ShortcutContextId): boolean {
  if (a === "application" || b === "application" || a === b) return true;
  if (a === "commandPalette" || b === "commandPalette") return true;
  if (
    (a === "markdownPanel" && b === "nonBrowserPanel") ||
    (a === "nonBrowserPanel" && b === "markdownPanel")
  ) {
    return true;
  }
  if (a === "browserOrFilePreviewTextEditor" || b === "browserOrFilePreviewTextEditor") {
    const paired = a === "browserOrFilePreviewTextEditor" ? b : a;
    return paired === "browserPanel" || paired === "nonBrowserPanel" || paired === "canvasLayout";
  }
  if (a === "canvasLayout" || b === "canvasLayout") return true;
  if (a === "canvasLayoutOutsideFocusedContent" || b === "canvasLayoutOutsideFocusedContent") {
    // browserOrFilePreviewTextEditor was fully handled above, so only
    // browserPanel and markdownPanel remain to exclude (mirrors Swift).
    const other = a === "canvasLayoutOutsideFocusedContent" ? b : a;
    return other !== "browserPanel" && other !== "markdownPanel";
  }
  return false;
}

/** A chord bound to an action within a context, ready for the resolver. */
export interface ResolvedBinding {
  actionId: string;
  chord: Chord;
  context: ShortcutContextId;
  /**
   * Numbered-digit family matching (`selectSurfaceByNumber`,
   * `selectWorkspaceByNumber`): the stored key is "1" but digits 1–9 match and
   * report the pressed digit.
   */
  usesNumberedDigitMatching?: boolean;
  /**
   * Router priority (mirrors `hasPriorityShortcutRouting`): when this
   * binding's context is active it beats non-priority bindings on the same
   * keystroke (e.g. sidebar Ctrl+1..5 over Select Workspace Ctrl+1..9).
   */
  priority?: boolean;
}

export type MatchResult =
  | { type: "action"; actionId: string; digit?: number }
  | { type: "pending" };

function bindingScore(binding: ResolvedBinding): number {
  if (binding.context === "commandPalette") return 4;
  if (binding.priority) return 3;
  if (binding.context !== "application") return 2;
  return 1;
}

/**
 * Stateful KeyboardEvent → action matcher with context filtering, numbered
 * digit families, priority routing, and two-stroke chord (`g g`) support.
 *
 * Returns `null` when the keystroke matched nothing — the caller lets it fall
 * through to the terminal/pane. This pass-through is the mechanism that keeps
 * unbound terminal control bytes (Ctrl+C, Ctrl+D, Ctrl+R, …) reaching the
 * shell.
 */
export class KeybindingResolver {
  private readonly bindings: ResolvedBinding[];
  private pending: ResolvedBinding[] = [];

  constructor(bindings: Iterable<ResolvedBinding>) {
    this.bindings = [...bindings];
  }

  /** Clears any armed chord prefix (call on focus change / Escape). */
  reset(): void {
    this.pending = [];
  }

  handleKey(event: KeyEventLike, context: MatchContext = {}): MatchResult | null {
    const key = normalizeEventKey(event);

    if (this.pending.length > 0) {
      const pending = this.pending;
      this.pending = [];
      if (key === "escape") return null;
      for (const binding of pending) {
        const second = binding.chord.second;
        if (!second) continue;
        if (binding.usesNumberedDigitMatching) {
          const digit = eventMatchesNumberedStroke(event, key, second);
          if (digit !== null) return { type: "action", actionId: binding.actionId, digit };
          continue;
        }
        if (eventMatchesStroke(event, key, second)) {
          return { type: "action", actionId: binding.actionId };
        }
      }
      // fall through: treat the stroke as a fresh keystroke
    }

    let best: { binding: ResolvedBinding; digit?: number } | null = null;
    const chordPrefixes: ResolvedBinding[] = [];

    for (const binding of this.bindings) {
      if (!isContextAvailable(binding.context, context)) continue;
      const isChord = binding.chord.second !== undefined;
      if (isChord) {
        if (eventMatchesStroke(event, key, binding.chord.first)) {
          chordPrefixes.push(binding);
        }
        continue;
      }
      let digit: number | undefined;
      if (binding.usesNumberedDigitMatching) {
        const matched = eventMatchesNumberedStroke(event, key, binding.chord.first);
        if (matched === null) continue;
        digit = matched;
      } else if (!eventMatchesStroke(event, key, binding.chord.first)) {
        continue;
      }
      if (best === null || bindingScore(binding) > bindingScore(best.binding)) {
        best = { binding, digit };
      }
    }

    if (best !== null) {
      const result: MatchResult = { type: "action", actionId: best.binding.actionId };
      if (best.digit !== undefined) result.digit = best.digit;
      return result;
    }
    if (chordPrefixes.length > 0) {
      this.pending = chordPrefixes;
      return { type: "pending" };
    }
    return null;
  }
}
