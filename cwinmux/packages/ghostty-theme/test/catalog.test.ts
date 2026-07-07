import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listThemes, loadThemeByName } from "../src/catalog.js";

const THEME_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "themes",
);

describe("listThemes", () => {
  const catalog = listThemes(THEME_DIR);

  it("enumerates every parseable fixture, sorted by name", () => {
    const names = catalog.map((e) => e.name);
    expect(names).toEqual([
      "0x96f",
      "Alabaster",
      "Apple System Colors",
      "Apple System Colors Light",
      "Edgy",
      "Monokai Pro",
    ]);
  });

  it("classifies light vs dark by background luminance", () => {
    const byName = Object.fromEntries(catalog.map((e) => [e.name, e.type]));
    expect(byName["Apple System Colors"]).toBe("dark");
    expect(byName["Apple System Colors Light"]).toBe("light");
    expect(byName["Alabaster"]).toBe("light");
    expect(byName["Monokai Pro"]).toBe("dark");
  });

  it("exposes each entry's path and background", () => {
    const alabaster = catalog.find((e) => e.name === "Alabaster")!;
    expect(alabaster.background).toBe("#f7f7f7");
    expect(alabaster.path.endsWith("Alabaster")).toBe(true);
  });

  it("returns [] for a missing directory", () => {
    expect(listThemes(path.join(THEME_DIR, "nope"))).toEqual([]);
  });
});

describe("loadThemeByName", () => {
  it("matches by exact name", () => {
    expect(loadThemeByName(THEME_DIR, "Monokai Pro")!.background).toBe("#2d2a2e");
  });
  it("matches case-insensitively", () => {
    expect(loadThemeByName(THEME_DIR, "apple system colors")!.name).toBe(
      "Apple System Colors",
    );
  });
  it("returns null when absent", () => {
    expect(loadThemeByName(THEME_DIR, "No Such Theme")).toBeNull();
  });
});
