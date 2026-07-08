import { describe, it, expect } from "vitest";
import { setByPath, removeByPath, JsoncEditError } from "../src/jsonc-editor.js";
import { parseJsonc } from "../src/json.js";

describe("setByPath — insert / replace preserving comments", () => {
  it("replaces an existing top-level string value in place", () => {
    const src = `{
  // theme override
  "theme": "old",
  "app": { "closeToTray": false }
}`;
    const out = setByPath(src, ["theme"], "new");
    expect(out).toContain("// theme override");
    expect(out).toContain('"theme": "new"');
    expect(parseJsonc(out)).toEqual({ theme: "new", app: { closeToTray: false } });
  });

  it("inserts a new top-level key at the end, adding the missing comma", () => {
    const src = `{
  "theme": "dark"
}`;
    const out = setByPath(src, ["paneBorderColor"], "#6B7280");
    // Previous last property gains a comma; new key is indented like siblings.
    expect(out).toContain('"theme": "dark",');
    expect(out).toContain('"paneBorderColor": "#6B7280"');
    expect(parseJsonc(out)).toEqual({ theme: "dark", paneBorderColor: "#6B7280" });
  });

  it("keeps a trailing line comment on an existing property when replacing", () => {
    const src = `{
  "a": 1, // keep me
  "b": 2
}`;
    const out = setByPath(src, ["b"], 5);
    expect(out).toContain("// keep me");
    expect(parseJsonc(out)).toEqual({ a: 1, b: 5 });
  });

  it("sets a value inside an existing nested object", () => {
    const src = `{
  "notifications": {
    // suppress toggle
    "suppressOnlyFocusedSurface": false
  }
}`;
    const out = setByPath(src, ["notifications", "suppressOnlyFocusedSurface"], true);
    expect(out).toContain("// suppress toggle");
    expect(parseJsonc(out)).toEqual({
      notifications: { suppressOnlyFocusedSurface: true },
    });
  });

  it("creates a missing nested object path", () => {
    const src = `{
  "theme": "dark"
}`;
    const out = setByPath(src, ["shortcuts", "bindings", "newTab"], "ctrl+alt+t");
    const parsed = parseJsonc<Record<string, unknown>>(out);
    expect(parsed).toEqual({
      theme: "dark",
      shortcuts: { bindings: { newTab: "ctrl+alt+t" } },
    });
  });

  it("adds a key into an existing intermediate object without recreating it", () => {
    const src = `{
  "shortcuts": {
    "bindings": {
      "newTab": "ctrl+t"
    }
  }
}`;
    const out = setByPath(src, ["shortcuts", "bindings", "closeTab"], "ctrl+shift+w");
    expect(parseJsonc(out)).toEqual({
      shortcuts: { bindings: { newTab: "ctrl+t", closeTab: "ctrl+shift+w" } },
    });
  });

  it("writes array values (chord as a two-stroke array)", () => {
    const src = `{}`;
    const out = setByPath(src, ["shortcuts", "bindings", "diffTop"], ["g", "g"]);
    expect(parseJsonc(out)).toEqual({ shortcuts: { bindings: { diffTop: ["g", "g"] } } });
  });

  it("preserves CRLF newlines when inserting", () => {
    const src = '{\r\n  "a": 1\r\n}';
    const out = setByPath(src, ["b"], 2);
    expect(out).toContain("\r\n");
    expect(out).not.toMatch(/[^\r]\n/); // no bare LF introduced
    expect(parseJsonc(out)).toEqual({ a: 1, b: 2 });
  });

  it("inserts into an empty object", () => {
    const out = setByPath("{}", ["theme"], "dark");
    expect(parseJsonc(out)).toEqual({ theme: "dark" });
  });

  it("throws on a non-object document", () => {
    expect(() => setByPath("[1,2,3]", ["a"], 1)).toThrow(JsoncEditError);
  });

  it("throws when a path segment is a non-object", () => {
    const src = `{ "theme": "dark" }`;
    expect(() => setByPath(src, ["theme", "nested"], 1)).toThrow(JsoncEditError);
  });
});

describe("removeByPath — removal preserving comments", () => {
  it("removes a middle property and its comma", () => {
    const src = `{
  "a": 1,
  "b": 2,
  "c": 3
}`;
    const out = removeByPath(src, ["b"]);
    expect(out).not.toBeNull();
    expect(parseJsonc(out!)).toEqual({ a: 1, c: 3 });
  });

  it("removes the last property (comma sits before it)", () => {
    const src = `{
  "a": 1,
  "b": 2
}`;
    const out = removeByPath(src, ["b"]);
    expect(parseJsonc(out!)).toEqual({ a: 1 });
    expect(out).not.toContain('"b"');
  });

  it("removes the sole property, leaving an empty object", () => {
    const src = `{
  "a": 1
}`;
    const out = removeByPath(src, ["a"]);
    expect(parseJsonc(out!)).toEqual({});
  });

  it("removes a nested property", () => {
    const src = `{
  "shortcuts": {
    "bindings": {
      "newTab": "ctrl+t",
      "closeTab": "ctrl+shift+w"
    }
  }
}`;
    const out = removeByPath(src, ["shortcuts", "bindings", "newTab"]);
    expect(parseJsonc(out!)).toEqual({
      shortcuts: { bindings: { closeTab: "ctrl+shift+w" } },
    });
  });

  it("carries the entry's trailing line comment out with it", () => {
    const src = `{
  "a": 1, // note a
  "b": 2
}`;
    const out = removeByPath(src, ["a"]);
    expect(out).not.toContain("note a");
    expect(parseJsonc(out!)).toEqual({ b: 2 });
  });

  it("is a no-op for a missing key", () => {
    const src = `{ "a": 1 }`;
    expect(removeByPath(src, ["nope"])).toBe(src);
  });

  it("is a no-op for a missing path segment", () => {
    const src = `{ "a": 1 }`;
    expect(removeByPath(src, ["x", "y"])).toBe(src);
  });

  it("returns null for a non-object document", () => {
    expect(removeByPath("[1]", ["a"])).toBeNull();
  });

  it("preserves other comments in the document", () => {
    const src = `{
  // header comment
  "a": 1,
  "b": 2
}`;
    const out = removeByPath(src, ["b"]);
    expect(out).toContain("// header comment");
  });
});

describe("round-trip", () => {
  it("set then remove returns to the original semantics", () => {
    const src = `{
  "theme": "dark"
}`;
    const withKey = setByPath(src, ["paneBorderColor"], "#111111");
    const removed = removeByPath(withKey, ["paneBorderColor"]);
    expect(parseJsonc(removed!)).toEqual({ theme: "dark" });
  });
});
