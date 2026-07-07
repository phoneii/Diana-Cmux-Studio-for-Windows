import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseGhosttyTheme, parsePaletteEntry } from "../src/theme.js";

const FIX = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "themes",
);
const read = (name: string) => fs.readFileSync(path.join(FIX, name), "utf-8");

describe("parsePaletteEntry", () => {
  it("parses N=#hex", () => {
    expect(parsePaletteEntry("4=#0869cb")).toEqual([4, "#0869cb"]);
  });
  it("parses bare hex and spaced syntax", () => {
    expect(parsePaletteEntry("0=000000")).toEqual([0, "#000000"]);
    expect(parsePaletteEntry("3 = #ffff00")).toEqual([3, "#ffff00"]);
  });
  it("rejects out-of-range indices and malformed entries", () => {
    expect(parsePaletteEntry("16=#123456")).toBeNull();
    expect(parsePaletteEntry("nope")).toBeNull();
  });
});

describe("parseGhosttyTheme — real catalog fixtures", () => {
  it("parses the stock dark default (Apple System Colors)", () => {
    const theme = parseGhosttyTheme(read("Apple System Colors"), "Apple System Colors")!;
    expect(theme).not.toBeNull();
    expect(theme.background).toBe("#1e1e1e");
    expect(theme.foreground).toBe("#ffffff");
    expect(theme.cursor).toBe("#98989d");
    expect(theme.cursorText).toBe("#ffffff");
    expect(theme.selectionBackground).toBe("#3f638b");
    expect(theme.selectionForeground).toBe("#ffffff");
    expect(theme.palette).toHaveLength(16);
    expect(theme.palette[4]).toBe("#0869cb");
    expect(theme.palette[15]).toBe("#ffffff");
  });

  it("parses the stock light default (Apple System Colors Light)", () => {
    const theme = parseGhosttyTheme(read("Apple System Colors Light"))!;
    expect(theme.background).toBe("#feffff");
    expect(theme.foreground).toBe("#000000");
    expect(theme.selectionBackground).toBe("#abd8ff");
    expect(theme.palette[11]).toBe("#e5bc00");
  });

  it("parses Monokai Pro and Alabaster", () => {
    expect(parseGhosttyTheme(read("Monokai Pro"))!.background).toBe("#2d2a2e");
    const alabaster = parseGhosttyTheme(read("Alabaster"))!;
    expect(alabaster.background).toBe("#f7f7f7");
    expect(alabaster.foreground).toBe("#000000");
  });
});

describe("parseGhosttyTheme — edge cases", () => {
  const edgy = parseGhosttyTheme(read("Edgy"), "Edgy");

  it("handles BOM, comments, bare hex, spaced and out-of-range palette entries", () => {
    expect(edgy).not.toBeNull();
    expect(edgy!.background).toBe("#101010");
    expect(edgy!.foreground).toBe("#fafafa"); // bare hex normalized
    expect(edgy!.palette[0]).toBe("#000000"); // bare hex
    expect(edgy!.palette[2]).toBe("#00ff00"); // #hex
    expect(edgy!.palette[3]).toBe("#ffff00"); // "3 = #ffff00"
    // out-of-range index 16 is ignored (palette stays length 16)
    expect(edgy!.palette).toHaveLength(16);
  });

  it("uses the `cursor` key when `cursor-color` is absent", () => {
    expect(edgy!.cursor).toBe("#abcdef");
  });

  it("leaves missing selection-foreground / cursor-text undefined", () => {
    expect(edgy!.selectionBackground).toBe("#333333");
    expect(edgy!.selectionForeground).toBeUndefined();
    expect(edgy!.cursorText).toBeUndefined();
  });

  it("returns null when neither background nor foreground is present", () => {
    expect(parseGhosttyTheme("# just a comment\nfont-size = 14\n")).toBeNull();
    expect(parseGhosttyTheme("")).toBeNull();
  });
});
