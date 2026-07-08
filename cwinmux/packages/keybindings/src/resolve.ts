/**
 * User-binding resolution: overlay `shortcuts.bindings` from cmux.json onto the
 * Windows defaults, produce matcher-ready `ResolvedBinding`s, and report chord
 * conflicts (two actions bound to the same chord in overlapping contexts).
 *
 * This is the single source the dispatch layer and the Settings UI both read:
 * the dispatch layer rebuilds its `KeybindingResolver` from `bindings`, and the
 * Keyboard Shortcuts settings section reads `effective` (per-action chord) plus
 * `conflicts` (for the conflict badge). User overrides are the ONLY realistic
 * source of conflicts — the shipped Windows defaults are collision-resolved and
 * covered by `windows-defaults.test.ts`.
 */
import { getAction, type ActionDefinition } from "./actions.js";
import {
  formatConfigBinding,
  parseConfigBinding,
  type Chord,
  type ConfigBindingValue,
  type ResolvedBinding,
  type ShortcutContextId,
} from "./parse.js";
import {
  contextsOverlap,
  isUnboundConfigToken,
} from "./parse.js";
import {
  DELIBERATE_SHARED_CHORDS,
  primaryBindingFor,
  resolvedWindowsBindings,
  type WindowsBindingResolved,
} from "./windows-defaults.js";

/** A chord bound to two or more actions whose contexts can co-occur. */
export interface BindingConflict {
  /** The shared chord, Windows-formatted for display (e.g. "Ctrl+Alt+T"). */
  chord: string;
  /** Action ids sharing the chord (2+). */
  actionIds: string[];
}

export interface ResolvedBindingSet {
  /** Matcher-ready bindings (feed to `KeybindingResolver`). */
  bindings: ResolvedBinding[];
  /** Effective primary chord per action id (null = explicitly unbound). */
  effective: Record<string, Chord | null>;
  /** Detected conflicts (empty when the config is clean). */
  conflicts: BindingConflict[];
  /** Action ids whose user override failed to parse (kept on the default). */
  invalid: string[];
}

/** True when this override token means "leave the default in place". */
function isDefaultToken(value: ConfigBindingValue | undefined): boolean {
  return typeof value === "string" && value.trim().toLowerCase() === "default";
}

/**
 * Serializes a chord to a stable grouping key. Case-insensitive on the cmux
 * form (arrow glyphs + canonical tokens), independent of context.
 */
function chordKey(chord: Chord): string {
  const formatted = formatConfigBinding(chord, "cmux");
  return (Array.isArray(formatted) ? formatted.join(" ") : formatted).toLowerCase();
}

function windowsChordLabel(chord: Chord): string {
  const formatted = formatConfigBinding(chord, "windows");
  const strokes = Array.isArray(formatted) ? formatted : [formatted];
  return strokes
    .map((stroke) =>
      stroke
        .split("+")
        .map((part) => (part.length <= 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
        .join("+"),
    )
    .join(" ");
}

const DELIBERATE_SHARED_KEYS = new Set(
  DELIBERATE_SHARED_CHORDS.map(([a, b]) => [a, b].sort().join("::")),
);

function pairIsDeliberate(a: string, b: string): boolean {
  return DELIBERATE_SHARED_KEYS.has([a, b].sort().join("::"));
}

function toResolved(binding: WindowsBindingResolved, chord: Chord): ResolvedBinding {
  const resolved: ResolvedBinding = {
    actionId: binding.actionId,
    chord,
    context: binding.contextOverride ?? binding.action.context,
  };
  if (binding.action.usesNumberedDigitMatching) resolved.usesNumberedDigitMatching = true;
  if (binding.action.hasPriorityShortcutRouting) resolved.priority = true;
  return resolved;
}

/**
 * Resolves the full binding set with user overrides applied.
 *
 * Overrides key on the cmux action id (the `shortcuts.bindings` key) and
 * replace that action's PRIMARY chord; additional bindings (e.g. the legacy
 * Ctrl+Tab surface cycling) are preserved. An override of `""`/`none`/`clear`
 * unbinds the action; `"default"` keeps the Windows default; anything
 * unparseable is ignored (the default stays) and reported in `invalid`.
 */
export function resolveBindings(
  userBindings: Record<string, unknown> = {},
): ResolvedBindingSet {
  const overrides = new Map<string, Chord | null>(); // actionId -> chord|null(unbound)
  const invalid: string[] = [];

  for (const [actionId, rawUnknown] of Object.entries(userBindings)) {
    const action = getAction(actionId);
    if (action === undefined) continue; // unknown action id — ignore
    // The value is untrusted JSON; parseConfigBinding tolerates bad shapes
    // (returns undefined), so a lenient cast is safe here.
    const rawValue = rawUnknown as ConfigBindingValue;
    if (isDefaultToken(rawValue)) continue; // keep default
    const parsed = parseConfigBinding(rawValue, {
      allowBareFirstStroke: action.allowsBareFirstStroke ?? false,
    });
    if (parsed === undefined) {
      // Explicit-unbound tokens parse to null above; only true garbage lands here.
      if (typeof rawValue === "string" && isUnboundConfigToken(rawValue)) {
        overrides.set(actionId, null);
      } else {
        invalid.push(actionId);
      }
      continue;
    }
    overrides.set(actionId, parsed); // null (unbound) or a Chord
  }

  const bindings: ResolvedBinding[] = [];
  const effective: Record<string, Chord | null> = {};

  for (const wb of resolvedWindowsBindings()) {
    const isPrimary = wb.isAdditional !== true;
    let chord: Chord | null = wb.parsedChord;

    if (isPrimary && overrides.has(wb.actionId)) {
      chord = overrides.get(wb.actionId)!; // Chord | null
    }

    if (isPrimary) {
      effective[wb.actionId] = chord;
    }
    if (chord !== null) {
      bindings.push(toResolved(wb, chord));
    }
  }

  return { bindings, effective, conflicts: detectConflicts(bindings), invalid };
}

/**
 * Groups bindings by chord and reports every group whose actions have
 * overlapping contexts and are not a deliberate shared pair.
 */
function detectConflicts(bindings: ResolvedBinding[]): BindingConflict[] {
  const byChord = new Map<string, ResolvedBinding[]>();
  for (const binding of bindings) {
    const key = chordKey(binding.chord);
    const list = byChord.get(key);
    if (list) list.push(binding);
    else byChord.set(key, [binding]);
  }

  const conflicts: BindingConflict[] = [];
  for (const group of byChord.values()) {
    if (group.length < 2) continue;
    const conflicting = new Set<string>();
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i]!;
        const b = group[j]!;
        if (a.actionId === b.actionId) continue;
        if (!contextsOverlap(a.context, b.context)) continue;
        if (pairIsDeliberate(a.actionId, b.actionId)) continue;
        // Priority routing (sidebar Ctrl+1..5 over Select Workspace) is an
        // intentional coexistence, not a conflict.
        if (a.priority !== b.priority) continue;
        conflicting.add(a.actionId);
        conflicting.add(b.actionId);
      }
    }
    if (conflicting.size >= 2) {
      conflicts.push({
        chord: windowsChordLabel(group[0]!.chord),
        actionIds: [...conflicting].sort(),
      });
    }
  }
  return conflicts;
}

/** The default (no-override) primary chord for an action, for reset-to-default UI. */
export function defaultChordFor(actionId: string): Chord | null {
  return primaryBindingFor(actionId)?.parsedChord ?? null;
}

/** All public (settings-visible) actions, with group + default chord. */
export interface ShortcutCatalogEntry {
  action: ActionDefinition;
  defaultChord: Chord | null;
}

export function shortcutCatalog(): ShortcutCatalogEntry[] {
  const entries: ShortcutCatalogEntry[] = [];
  for (const wb of resolvedWindowsBindings()) {
    if (wb.isAdditional === true) continue;
    if (wb.action.isHiddenFromSettings === true) continue;
    entries.push({ action: wb.action, defaultChord: wb.parsedChord });
  }
  return entries;
}
