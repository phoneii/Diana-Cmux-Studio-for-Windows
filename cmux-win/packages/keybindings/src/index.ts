/**
 * @cmux-win/keybindings — cmux's default keyboard shortcuts translated to
 * Windows, as data plus resolution logic.
 *
 * Sources: upstream cmux (pinned `bd0b24b`) `Sources/KeyboardShortcutSettings.swift`,
 * `Sources/KeyboardShortcutActionContext.swift`,
 * `Sources/KeyboardShortcutSettingsFileStore*.swift`.
 */

export type { ActionDefinition, ActionGroup } from "./actions.js";
export { ACTIONS, ACTION_IDS, getAction } from "./actions.js";

export type {
  Chord,
  ConfigBindingValue,
  ConfigFormatStyle,
  ConfigStrokeObject,
  KeyEventLike,
  MatchContext,
  MatchResult,
  ParseChordOptions,
  ResolvedBinding,
  ShortcutContextId,
  Stroke,
} from "./parse.js";
export {
  ARROW_DOWN,
  ARROW_LEFT,
  ARROW_RIGHT,
  ARROW_UP,
  KeybindingResolver,
  chord,
  contextsOverlap,
  formatConfigBinding,
  formatConfigStroke,
  isContextAvailable,
  isUnboundConfigToken,
  normalizeEventKey,
  parseConfigBinding,
  parseConfigStroke,
  toElectronAccelerator,
} from "./parse.js";

export type { WindowsBinding, WindowsBindingResolved } from "./windows-defaults.js";
export {
  DELIBERATE_SHARED_CHORDS,
  PROTECTED_TERMINAL_STROKES,
  TERMINAL_REACHABLE_CONTEXTS,
  WINDOWS_BINDINGS,
  divergences,
  naiveWindowsChord,
  primaryBindingFor,
  resolvedWindowsBindings,
  windowsResolverBindings,
} from "./windows-defaults.js";

export { renderKeybindingsDoc } from "./doc.js";

export type {
  BindingConflict,
  ResolvedBindingSet,
  ShortcutCatalogEntry,
} from "./resolve.js";
export { resolveBindings, defaultChordFor, shortcutCatalog } from "./resolve.js";
