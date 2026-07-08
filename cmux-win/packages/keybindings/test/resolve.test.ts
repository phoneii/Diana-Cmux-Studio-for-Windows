import { describe, it, expect } from "vitest";
import {
  resolveBindings,
  defaultChordFor,
  shortcutCatalog,
  formatConfigBinding,
  primaryBindingFor,
} from "../src/index.js";

function effectiveLabel(actionId: string, overrides = {}): string | null {
  const chord = resolveBindings(overrides).effective[actionId];
  if (chord === undefined || chord === null) return chord === null ? "" : null;
  return formatConfigBinding(chord, "cmux").toString();
}

describe("resolveBindings — no overrides", () => {
  it("matches the shipped Windows defaults and has no conflicts", () => {
    const set = resolveBindings();
    expect(set.conflicts).toEqual([]);
    expect(set.invalid).toEqual([]);
    // newTab default is ctrl+n on Windows.
    expect(formatConfigBinding(set.effective["newTab"]!, "cmux")).toBe("ctrl+n");
    // Every primary binding appears in the matcher set.
    expect(set.bindings.some((b) => b.actionId === "newTab")).toBe(true);
  });
});

describe("resolveBindings — user overrides", () => {
  it("overrides an action's primary chord", () => {
    const set = resolveBindings({ newTab: "ctrl+alt+t" });
    expect(formatConfigBinding(set.effective["newTab"]!, "windows")).toBe("ctrl+alt+t");
    const binding = set.bindings.find((b) => b.actionId === "newTab");
    expect(binding).toBeDefined();
    expect(formatConfigBinding(binding!.chord, "windows")).toBe("ctrl+alt+t");
  });

  it("unbinds an action with an empty/none value", () => {
    for (const token of ["", "none", "clear"]) {
      const set = resolveBindings({ newTab: token });
      expect(set.effective["newTab"]).toBeNull();
      expect(set.bindings.some((b) => b.actionId === "newTab")).toBe(false);
    }
  });

  it("keeps the default for a 'default' token", () => {
    const set = resolveBindings({ newTab: "default" });
    expect(formatConfigBinding(set.effective["newTab"]!, "cmux")).toBe("ctrl+n");
  });

  it("reports an invalid override and keeps the default", () => {
    const set = resolveBindings({ newTab: "ctrl+notakey+zzz" });
    expect(set.invalid).toContain("newTab");
    expect(formatConfigBinding(set.effective["newTab"]!, "cmux")).toBe("ctrl+n");
  });

  it("ignores unknown action ids", () => {
    const set = resolveBindings({ notARealAction: "ctrl+j" });
    expect(set.conflicts).toEqual([]);
    expect(set.invalid).toEqual([]);
  });

  it("accepts an object-form (recorder) binding", () => {
    const set = resolveBindings({
      newTab: { first: { key: "t", control: true, option: true } },
    });
    expect(formatConfigBinding(set.effective["newTab"]!, "windows")).toBe("ctrl+alt+t");
  });
});

describe("conflict detection", () => {
  it("flags two application-context actions bound to the same chord", () => {
    // Rebind closeTab onto newTab's default chord (ctrl+n), both application ctx.
    const set = resolveBindings({ closeTab: "ctrl+n" });
    const conflict = set.conflicts.find((c) => c.actionIds.includes("newTab") && c.actionIds.includes("closeTab"));
    expect(conflict).toBeDefined();
    expect(conflict!.chord.toLowerCase()).toContain("ctrl+n");
  });

  it("does not flag deliberate shared chords", () => {
    // groupSelectedWorkspaces + toggleReactGrab share ctrl+shift+g by design.
    const set = resolveBindings();
    const bad = set.conflicts.find(
      (c) => c.actionIds.includes("groupSelectedWorkspaces") && c.actionIds.includes("toggleReactGrab"),
    );
    expect(bad).toBeUndefined();
  });
});

describe("catalog + defaults", () => {
  it("shortcutCatalog excludes hidden + additional bindings", () => {
    const catalog = shortcutCatalog();
    expect(catalog.some((e) => e.action.id === "newTab")).toBe(true);
    expect(catalog.some((e) => e.action.id === "switchRightSidebarToFiles")).toBe(false); // hidden
  });

  it("defaultChordFor matches the primary binding", () => {
    const def = defaultChordFor("newTab");
    expect(def).not.toBeNull();
    expect(formatConfigBinding(def, "cmux")).toBe(
      formatConfigBinding(primaryBindingFor("newTab")!.parsedChord, "cmux"),
    );
  });
});
