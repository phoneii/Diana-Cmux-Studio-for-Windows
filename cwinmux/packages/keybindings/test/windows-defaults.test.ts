import { describe, expect, it } from "vitest";
import {
  ACTIONS,
  DELIBERATE_SHARED_CHORDS,
  PROTECTED_TERMINAL_STROKES,
  TERMINAL_REACHABLE_CONTEXTS,
  chord,
  contextsOverlap,
  divergences,
  formatConfigBinding,
  naiveWindowsChord,
  resolvedWindowsBindings,
  type Stroke,
  type WindowsBindingResolved,
} from "../src/index.js";

const bindings = resolvedWindowsBindings();

function effectiveContext(binding: WindowsBindingResolved) {
  return binding.contextOverride ?? binding.action.context;
}

function strokeModifiersEqual(a: Stroke, b: Stroke): boolean {
  return a.command === b.command && a.shift === b.shift && a.option === b.option && a.control === b.control;
}

function isDigit(key: string): boolean {
  return /^[1-9]$/.test(key);
}

function strokesConflict(a: Stroke, aNumbered: boolean, b: Stroke, bNumbered: boolean): boolean {
  if (!strokeModifiersEqual(a, b)) return false;
  if (aNumbered && bNumbered) return isDigit(a.key) && isDigit(b.key);
  if (aNumbered) return isDigit(b.key);
  if (bNumbered) return isDigit(a.key);
  return a.key === b.key;
}

function bindingsConflict(a: WindowsBindingResolved, b: WindowsBindingResolved): boolean {
  if (a.parsedChord === null || b.parsedChord === null) return false;
  const aNumbered = a.action.usesNumberedDigitMatching ?? false;
  const bNumbered = b.action.usesNumberedDigitMatching ?? false;
  if (!strokesConflict(a.parsedChord.first, aNumbered, b.parsedChord.first, bNumbered)) return false;
  const aSecond = a.parsedChord.second;
  const bSecond = b.parsedChord.second;
  if (aSecond === undefined && bSecond === undefined) return true;
  if (aSecond === undefined || bSecond === undefined) return false; // prefix vs full: distinct bindings
  return strokesConflict(aSecond, aNumbered, bSecond, bNumbered);
}

describe("catalog coverage", () => {
  it("covers all 112 cmux actions", () => {
    expect(ACTIONS.length).toBe(112);
  });

  it("keeps the renamed raw value verbatim (toggleRightSidebar → toggleFileExplorer)", () => {
    expect(ACTIONS.some((action) => action.id === "toggleFileExplorer")).toBe(true);
    expect(ACTIONS.some((action) => action.id === "toggleRightSidebar")).toBe(false);
  });

  it("has exactly one primary Windows binding per action", () => {
    const primaries = bindings.filter((binding) => !binding.isAdditional);
    expect(primaries.length).toBe(ACTIONS.length);
    const seen = new Set(primaries.map((binding) => binding.actionId));
    for (const action of ACTIONS) {
      expect(seen.has(action.id), action.id).toBe(true);
    }
  });

  it("additional bindings belong to actions that also have a primary binding", () => {
    for (const binding of bindings.filter((b) => b.isAdditional)) {
      expect(
        bindings.some((other) => other.actionId === binding.actionId && !other.isAdditional),
        binding.actionId,
      ).toBe(true);
    }
  });
});

describe("windows chord hygiene", () => {
  it("never uses the Cmd/meta modifier", () => {
    for (const binding of bindings) {
      if (binding.parsedChord === null) continue;
      expect(binding.parsedChord.first.command, binding.actionId).toBe(false);
      expect(binding.parsedChord.second?.command ?? false, binding.actionId).toBe(false);
    }
  });

  it("stores chords in canonical windows format", () => {
    for (const binding of bindings) {
      if (binding.parsedChord === null) continue;
      const formatted = formatConfigBinding(binding.parsedChord, "windows");
      expect(formatted, binding.actionId).toEqual(binding.chord);
    }
  });

  it("respects allowsChordShortcut and numbered-digit shape", () => {
    for (const binding of bindings) {
      if (binding.parsedChord === null) continue;
      if (binding.action.disallowsChordShortcut) {
        expect(binding.parsedChord.second, binding.actionId).toBeUndefined();
      }
      if (binding.action.usesNumberedDigitMatching) {
        expect(binding.parsedChord.first.key, binding.actionId).toBe("1");
      }
    }
  });
});

describe("terminal collision policy", () => {
  const protectedChords = PROTECTED_TERMINAL_STROKES.map((entry) => ({
    ...entry,
    stroke: chord(entry.chord).first,
  }));

  it("no terminal-reachable binding shadows a hard-protected terminal chord", () => {
    for (const binding of bindings) {
      if (binding.parsedChord === null) continue;
      if (!TERMINAL_REACHABLE_CONTEXTS.has(effectiveContext(binding))) continue;
      for (const entry of protectedChords) {
        const shadows =
          strokesConflict(binding.parsedChord.first, false, entry.stroke, false) &&
          binding.parsedChord.second === undefined;
        // The only exemption: cmux's macOS default already deliberately uses
        // the same Ctrl chord (Cmd-free), i.e. upstream accepts the shadow.
        const macUsesSameCtrlChord =
          binding.macChord !== null &&
          binding.macChord.second === undefined &&
          !binding.macChord.first.command &&
          strokesConflict(binding.macChord.first, false, entry.stroke, false);
        expect(
          shadows && !macUsesSameCtrlChord,
          `${binding.actionId} must not shadow ${entry.chord} (${entry.meaning})`,
        ).toBe(false);
      }
    }
  });

  it("documents every terminal-reachable bare Ctrl+letter shadow with a note or rationale", () => {
    for (const binding of bindings) {
      if (binding.parsedChord === null || binding.parsedChord.second !== undefined) continue;
      if (!TERMINAL_REACHABLE_CONTEXTS.has(effectiveContext(binding))) continue;
      const stroke = binding.parsedChord.first;
      const bareCtrlLetter =
        stroke.control && !stroke.shift && !stroke.option && /^[a-z]$/.test(stroke.key);
      if (!bareCtrlLetter) continue;
      expect(
        (binding.note ?? binding.rationale ?? "").length > 0,
        `${binding.actionId} (ctrl+${stroke.key}) needs a documented judgment call`,
      ).toBe(true);
    }
  });

  it("reserves Ctrl+Shift+C / Ctrl+Shift+V for terminal copy/paste", () => {
    for (const binding of bindings) {
      if (binding.parsedChord === null) continue;
      for (const reserved of [chord("ctrl+shift+c"), chord("ctrl+shift+v")]) {
        expect(
          strokesConflict(binding.parsedChord.first, false, reserved.first, false) &&
            binding.parsedChord.second === undefined,
          `${binding.actionId} must not take ${formatConfigBinding(reserved, "windows")}`,
        ).toBe(false);
      }
    }
  });
});

describe("uniqueness per context", () => {
  const sharedPairs = new Set(
    DELIBERATE_SHARED_CHORDS.flatMap(([a, b]) => [`${a}|${b}`, `${b}|${a}`]),
  );

  it("no two bindings collide unless contexts are disjoint or the pair is deliberately shared", () => {
    for (let i = 0; i < bindings.length; i += 1) {
      for (let j = i + 1; j < bindings.length; j += 1) {
        const a = bindings[i]!;
        const b = bindings[j]!;
        if (a.actionId === b.actionId) continue;
        if (!bindingsConflict(a, b)) continue;
        const overlap = contextsOverlap(effectiveContext(a), effectiveContext(b));
        if (!overlap) continue;
        expect(
          sharedPairs.has(`${a.actionId}|${b.actionId}`),
          `undocumented chord collision: ${a.actionId} vs ${b.actionId} on ${JSON.stringify(a.chord)}`,
        ).toBe(true);
      }
    }
  });

  it("every deliberately shared pair is resolvable by priority or specificity", () => {
    for (const [aId, bId] of DELIBERATE_SHARED_CHORDS) {
      const a = bindings.find((binding) => binding.actionId === aId && !binding.isAdditional);
      const b = bindings.find((binding) => binding.actionId === bId && !binding.isAdditional);
      expect(a, aId).toBeDefined();
      expect(b, bId).toBeDefined();
      if (!a || !b) continue;
      const aCtx = effectiveContext(a);
      const bCtx = effectiveContext(b);
      const priorityResolvable =
        (a.action.hasPriorityShortcutRouting ?? false) !== (b.action.hasPriorityShortcutRouting ?? false) ||
        (aCtx === "commandPalette") !== (bCtx === "commandPalette") ||
        (aCtx === "application") !== (bCtx === "application");
      // groupSelectedWorkspaces/toggleReactGrab both sit in application
      // context — that pair is resolved by handler pass-through, as upstream.
      const handlerResolved =
        sharedPairs.has(`${aId}|${bId}`) && aId === "groupSelectedWorkspaces";
      expect(priorityResolvable || handlerResolved, `${aId} vs ${bId}`).toBe(true);
    }
  });
});

describe("divergence accounting", () => {
  it("every divergence from plain Cmd→Ctrl carries a rationale (or is a documented addition)", () => {
    for (const binding of divergences()) {
      const documented = binding.isAdditional
        ? (binding.note ?? binding.rationale ?? "").length > 0
        : (binding.rationale ?? "").length > 0;
      expect(documented, `${binding.actionId} diverges without rationale`).toBe(true);
    }
  });

  it("non-diverging bindings do not carry a rationale (notes only)", () => {
    for (const binding of bindings) {
      if (!binding.diverges) {
        expect(binding.rationale, binding.actionId).toBeUndefined();
      }
    }
  });

  it("naiveWindowsChord folds Cmd and macOS-Ctrl onto Ctrl", () => {
    expect(naiveWindowsChord(chord("cmd+ctrl+w"))).toEqual(chord("ctrl+w"));
    expect(naiveWindowsChord(chord("cmd+opt+u"))).toEqual(chord("ctrl+alt+u"));
    expect(naiveWindowsChord(null)).toBeNull();
  });

  it("spot-checks the headline decisions", () => {
    const byId = new Map(
      bindings.filter((binding) => !binding.isAdditional).map((binding) => [binding.actionId, binding]),
    );
    expect(byId.get("splitRight")?.chord).toBe("alt+shift+=");
    expect(byId.get("splitDown")?.chord).toBe("alt+shift+-");
    expect(byId.get("closeTab")?.chord).toBe("ctrl+shift+w");
    expect(byId.get("closeWindow")?.chord).toBe("alt+f4");
    expect(byId.get("toggleFullScreen")?.chord).toBe("f11");
    expect(byId.get("renameTab")?.chord).toBe("ctrl+f2");
    expect(byId.get("focusHistoryBack")?.chord).toBe("alt+left");
    expect(byId.get("browserReload")?.chord).toBe("ctrl+r");
    expect(byId.get("useSelectionForFind")?.chord).toBeNull();
    expect(byId.get("openDiffViewer")?.chord).toBe("ctrl+shift+d");
    expect(byId.get("selectWorkspaceByNumber")?.chord).toBe("ctrl+1");
    expect(byId.get("selectSurfaceByNumber")?.chord).toBe("ctrl+alt+1");
    expect(byId.get("commandPalette")?.chord).toBe("ctrl+shift+p");
    expect(byId.get("toggleTerminalCopyMode")?.chord).toBe("ctrl+shift+m");
  });
});
