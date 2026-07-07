import { describe, expect, it } from "vitest";
import {
  KeybindingResolver,
  normalizeEventKey,
  windowsResolverBindings,
  type KeyEventLike,
} from "../src/index.js";

function key(spec: Partial<KeyEventLike> & { key: string }): KeyEventLike {
  return { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...spec };
}

function resolver(): KeybindingResolver {
  return new KeybindingResolver(windowsResolverBindings());
}

describe("normalizeEventKey", () => {
  it("prefers event.code so shifted layouts still match", () => {
    expect(normalizeEventKey(key({ key: "P", code: "KeyP", shiftKey: true }))).toBe("p");
    expect(normalizeEventKey(key({ key: "+", code: "Equal", shiftKey: true }))).toBe("=");
    expect(normalizeEventKey(key({ key: "!", code: "Digit1", shiftKey: true }))).toBe("1");
    expect(normalizeEventKey(key({ key: "Enter", code: "NumpadEnter" }))).toBe("\r");
  });

  it("falls back to event.key without a code", () => {
    expect(normalizeEventKey(key({ key: "ArrowLeft" }))).toBe("←");
    expect(normalizeEventKey(key({ key: "F11" }))).toBe("f11");
    expect(normalizeEventKey(key({ key: "[" }))).toBe("[");
    expect(normalizeEventKey(key({ key: "Control" }))).toBeNull();
  });
});

describe("KeybindingResolver", () => {
  it("matches modifier chords exactly", () => {
    const r = resolver();
    expect(r.handleKey(key({ key: "p", code: "KeyP", ctrlKey: true, shiftKey: true }))).toEqual({
      type: "action",
      actionId: "commandPalette",
    });
    // extra modifier must not match
    expect(
      r.handleKey(key({ key: "p", code: "KeyP", ctrlKey: true, shiftKey: true, altKey: true })),
    ).toBeNull();
    // meta (Win key) held must not match
    expect(
      r.handleKey(key({ key: "p", code: "KeyP", ctrlKey: true, shiftKey: true, metaKey: true })),
    ).toBeNull();
  });

  it("routes by context: Ctrl+R reloads a focused browser but reaches the shell otherwise", () => {
    const r = resolver();
    const ctrlR = key({ key: "r", code: "KeyR", ctrlKey: true });
    expect(r.handleKey(ctrlR, { browserFocus: true })).toEqual({
      type: "action",
      actionId: "browserReload",
    });
    // terminal focus: nothing matches; the byte passes through to the PTY
    expect(r.handleKey(ctrlR, {})).toBeNull();
  });

  it("keeps the hard-protected terminal chords unmatched in terminal focus", () => {
    const r = resolver();
    for (const letter of ["c", "d", "a", "e", "l", "r"]) {
      const evt = key({ key: letter, code: `Key${letter.toUpperCase()}`, ctrlKey: true });
      expect(r.handleKey(evt, {}), `ctrl+${letter}`).toBeNull();
    }
    // Ctrl+[ is ESC
    expect(r.handleKey(key({ key: "[", code: "BracketLeft", ctrlKey: true }), {})).toBeNull();
  });

  it("gates browser-scoped Ctrl+L to browser focus", () => {
    const r = resolver();
    const ctrlL = key({ key: "l", code: "KeyL", ctrlKey: true });
    expect(r.handleKey(ctrlL, { browserFocus: true })).toEqual({
      type: "action",
      actionId: "focusBrowserAddressBar",
    });
    expect(r.handleKey(ctrlL, {})).toBeNull();
    // the app-wide chord works from anywhere
    expect(r.handleKey(key({ key: "l", code: "KeyL", ctrlKey: true, shiftKey: true }), {})).toEqual({
      type: "action",
      actionId: "focusBrowserAddressBar",
    });
  });

  it("prefers the browser-context action on shared chords (Alt+Left)", () => {
    const r = resolver();
    const altLeft = key({ key: "ArrowLeft", code: "ArrowLeft", altKey: true });
    expect(r.handleKey(altLeft, { browserFocus: true })).toEqual({
      type: "action",
      actionId: "browserBack",
    });
    expect(r.handleKey(altLeft, {})).toEqual({ type: "action", actionId: "focusHistoryBack" });
  });

  it("lets the open palette own Ctrl+N/Ctrl+P, otherwise they are app actions", () => {
    const r = resolver();
    const ctrlN = key({ key: "n", code: "KeyN", ctrlKey: true });
    expect(r.handleKey(ctrlN, { commandPaletteVisible: true })).toEqual({
      type: "action",
      actionId: "commandPaletteNext",
    });
    expect(r.handleKey(ctrlN, {})).toEqual({ type: "action", actionId: "newTab" });
    const ctrlP = key({ key: "p", code: "KeyP", ctrlKey: true });
    expect(r.handleKey(ctrlP, { commandPaletteVisible: true })).toEqual({
      type: "action",
      actionId: "commandPalettePrevious",
    });
    expect(r.handleKey(ctrlP, {})).toEqual({ type: "action", actionId: "goToWorkspace" });
  });

  it("matches numbered digit families and reports the digit", () => {
    const r = resolver();
    expect(r.handleKey(key({ key: "7", code: "Digit7", ctrlKey: true }), {})).toEqual({
      type: "action",
      actionId: "selectWorkspaceByNumber",
      digit: 7,
    });
    expect(r.handleKey(key({ key: "3", code: "Digit3", ctrlKey: true, altKey: true }), {})).toEqual({
      type: "action",
      actionId: "selectSurfaceByNumber",
      digit: 3,
    });
  });

  it("gives sidebar mode keys priority over Select Workspace only in sidebar focus", () => {
    const r = resolver();
    const ctrl2 = key({ key: "2", code: "Digit2", ctrlKey: true });
    expect(r.handleKey(ctrl2, { sidebarFocus: true })).toEqual({
      type: "action",
      actionId: "switchRightSidebarToFind",
    });
    expect(r.handleKey(ctrl2, {})).toEqual({
      type: "action",
      actionId: "selectWorkspaceByNumber",
      digit: 2,
    });
    // digits without a sidebar-mode binding fall through to Select Workspace even in the sidebar
    expect(r.handleKey(key({ key: "8", code: "Digit8", ctrlKey: true }), { sidebarFocus: true })).toEqual({
      type: "action",
      actionId: "selectWorkspaceByNumber",
      digit: 8,
    });
  });

  it("resolves the g g chord in the diff viewer", () => {
    const r = resolver();
    const g = key({ key: "g", code: "KeyG" });
    expect(r.handleKey(g, { browserFocus: true })).toEqual({ type: "pending" });
    expect(r.handleKey(g, { browserFocus: true })).toEqual({
      type: "action",
      actionId: "diffViewerScrollToTop",
    });
    // bare g outside the diff/browser context matches nothing
    expect(r.handleKey(g, {})).toBeNull();
  });

  it("abandons a pending chord on mismatch and re-evaluates the stroke fresh", () => {
    const r = resolver();
    const g = key({ key: "g", code: "KeyG" });
    expect(r.handleKey(g, { browserFocus: true })).toEqual({ type: "pending" });
    expect(r.handleKey(key({ key: "j", code: "KeyJ" }), { browserFocus: true })).toEqual({
      type: "action",
      actionId: "diffViewerScrollDown",
    });
    // Escape cancels a pending chord
    expect(r.handleKey(g, { browserFocus: true })).toEqual({ type: "pending" });
    expect(r.handleKey(key({ key: "Escape", code: "Escape" }), { browserFocus: true })).toBeNull();
    expect(r.handleKey(key({ key: "j", code: "KeyJ" }), { browserFocus: true })).toEqual({
      type: "action",
      actionId: "diffViewerScrollDown",
    });
  });

  it("filters markdown vs browser zoom by context", () => {
    const r = resolver();
    const ctrlEq = key({ key: "=", code: "Equal", ctrlKey: true });
    expect(r.handleKey(ctrlEq, { browserFocus: true })).toEqual({
      type: "action",
      actionId: "browserZoomIn",
    });
    expect(r.handleKey(ctrlEq, { markdownFocus: true })).toEqual({
      type: "action",
      actionId: "markdownZoomIn",
    });
    expect(r.handleKey(ctrlEq, {})).toBeNull();
  });

  it("matches WT-style splits and canvas chords", () => {
    const r = resolver();
    expect(r.handleKey(key({ key: "+", code: "Equal", altKey: true, shiftKey: true }), {})).toEqual({
      type: "action",
      actionId: "splitRight",
    });
    expect(r.handleKey(key({ key: "_", code: "Minus", altKey: true, shiftKey: true }), {})).toEqual({
      type: "action",
      actionId: "splitDown",
    });
    const canvasZoom = key({ key: "=", code: "Equal", ctrlKey: true, altKey: true });
    expect(r.handleKey(canvasZoom, { workspaceCanvasLayout: true })).toEqual({
      type: "action",
      actionId: "canvasZoomIn",
    });
    expect(r.handleKey(canvasZoom, {})).toBeNull();
  });
});
