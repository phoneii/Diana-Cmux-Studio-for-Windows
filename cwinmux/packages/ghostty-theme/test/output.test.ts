import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveAppearance } from "../src/resolve.js";
import { toCssVariables, toXtermTheme } from "../src/output.js";

const THEME_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "themes",
);

const darkDefault = resolveAppearance({ systemDark: true, themeDir: THEME_DIR });

describe("toXtermTheme", () => {
  it("maps palette slots to xterm ITheme color names", () => {
    const t = toXtermTheme(darkDefault);
    expect(t.background).toBe("#1e1e1e");
    expect(t.foreground).toBe("#ffffff");
    expect(t.cursor).toBe("#98989d");
    expect(t.black).toBe("#1a1a1a");
    expect(t.blue).toBe("#0869cb");
    expect(t.brightWhite).toBe("#ffffff");
    expect(t.selectionBackground).toBe("#3f638b");
    expect(t.selectionForeground).toBe("#ffffff");
    expect(t.cursorAccent).toBe("#ffffff");
  });

  it("produces exactly the expected key shape", () => {
    const keys = Object.keys(toXtermTheme(darkDefault)).sort();
    expect(keys).toEqual(
      [
        "background",
        "black",
        "blue",
        "brightBlack",
        "brightBlue",
        "brightCyan",
        "brightGreen",
        "brightMagenta",
        "brightRed",
        "brightWhite",
        "brightYellow",
        "cursor",
        "cursorAccent",
        "cyan",
        "foreground",
        "green",
        "magenta",
        "red",
        "selectionBackground",
        "selectionForeground",
        "white",
        "yellow",
      ].sort(),
    );
  });
});

describe("toCssVariables", () => {
  const vars = toCssVariables(darkDefault);

  it("emits terminal vars following appearance.ts --cmux-* conventions", () => {
    expect(vars["--cmux-terminal-bg"]).toBe("#1e1e1e");
    expect(vars["--cmux-terminal-fg"]).toBe("#ffffff");
    expect(vars["--cmux-terminal-cursor"]).toBe("#98989d");
    expect(vars["--cmux-terminal-selection-bg"]).toBe("#3f638b");
    expect(vars["--cmux-terminal-font-family"]).toBe("Menlo");
    expect(vars["--cmux-terminal-font-size"]).toBe("12px");
  });

  it("emits all 16 palette vars", () => {
    for (let i = 0; i < 16; i += 1) {
      expect(vars[`--cmux-terminal-palette-${i}`]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("derives diff addition/deletion colors from palette green/red", () => {
    // dark default: bright green #32d74b clears contrast on #1e1e1e
    expect(vars["--cmux-diff-addition-fg"]).toBe("#32d74b");
    expect(vars["--cmux-diff-deletion-fg"]).toBe("#ff453a");
  });
});
