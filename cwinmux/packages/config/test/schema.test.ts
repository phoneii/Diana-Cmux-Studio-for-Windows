import { describe, it, expect } from "vitest";
import {
  resolveConfig,
  DEFAULT_CONFIG,
  changedSections,
  configsEqual,
} from "../src/schema.js";
import { parseJsonc, getRawByPath, splitPath } from "../src/json.js";

describe("resolveConfig", () => {
  it("returns defaults for an empty / non-object config", () => {
    expect(resolveConfig({})).toEqual(DEFAULT_CONFIG);
    expect(resolveConfig(null)).toEqual(DEFAULT_CONFIG);
    expect(resolveConfig("nope")).toEqual(DEFAULT_CONFIG);
  });

  it("reads pane border colors (valid 6-digit hex only)", () => {
    const c = resolveConfig({ paneBorderColor: "#6B7280", activePaneBorderColor: "bad" });
    expect(c.paneBorderColor).toBe("#6B7280");
    expect(c.activePaneBorderColor).toBeNull();
  });

  it("honors session.restoreOnLaunch and notifications.suppressOnlyFocusedSurface", () => {
    const c = resolveConfig({
      session: { restoreOnLaunch: false },
      notifications: { suppressOnlyFocusedSurface: true },
    });
    expect(c.session.restoreOnLaunch).toBe(false);
    expect(c.notifications.suppressOnlyFocusedSurface).toBe(true);
  });

  it("clamps the sidebar default width", () => {
    expect(resolveConfig({ sidebar: { defaultWidth: 10 } }).sidebar.defaultWidth).toBe(180);
    expect(resolveConfig({ sidebar: { defaultWidth: 9999 } }).sidebar.defaultWidth).toBe(600);
    expect(resolveConfig({ sidebar: { defaultWidth: 320 } }).sidebar.defaultWidth).toBe(320);
  });

  it("accepts theme from app.theme or top-level theme", () => {
    expect(resolveConfig({ app: { theme: "Dracula" } }).app.theme).toBe("Dracula");
    expect(resolveConfig({ theme: "Nord" }).app.theme).toBe("Nord");
  });

  it("passes shortcuts.bindings through untyped", () => {
    const c = resolveConfig({ shortcuts: { bindings: { newTab: "ctrl+alt+t" } } });
    expect(c.shortcutBindings).toEqual({ newTab: "ctrl+alt+t" });
  });

  it("reads terminal + wsl keys", () => {
    const c = resolveConfig({
      terminal: { fontFamily: "JetBrains Mono", fontSize: 14, scrollback: 5000 },
      wsl: { defaultDistro: "Ubuntu" },
    });
    expect(c.terminal).toEqual({ fontFamily: "JetBrains Mono", fontSize: 14, scrollback: 5000 });
    expect(c.wsl.defaultDistro).toBe("Ubuntu");
  });

  it("tolerates a real cmux.json superset with unknown keys", () => {
    const raw = parseJsonc(`{
      // real cmux keys we don't implement
      "automation": { "workspaceAutoNaming": true },
      "diffViewer": { "defaultLayout": "split" },
      "theme": "dark",
      "notifications": { "suppressOnlyFocusedSurface": true }
    }`);
    const c = resolveConfig(raw);
    expect(c.app.theme).toBe("dark");
    expect(c.notifications.suppressOnlyFocusedSurface).toBe(true);
  });
});

describe("diffing", () => {
  it("changedSections reports only the sections that differ", () => {
    const a = resolveConfig({});
    const b = resolveConfig({ notifications: { suppressOnlyFocusedSurface: true } });
    expect(changedSections(a, b)).toEqual(["notifications"]);
    expect(configsEqual(a, a)).toBe(true);
    expect(configsEqual(a, b)).toBe(false);
  });
});

describe("path helpers", () => {
  it("splitPath / getRawByPath navigate dotted paths", () => {
    expect(splitPath("a.b.c")).toEqual(["a", "b", "c"]);
    expect(splitPath("")).toEqual([]);
    const raw = { a: { b: { c: 3 } } };
    expect(getRawByPath(raw, ["a", "b", "c"])).toBe(3);
    expect(getRawByPath(raw, ["a", "x"])).toBeUndefined();
  });
});
