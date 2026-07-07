import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CWINMUX_DEFAULT_DARK,
  CWINMUX_DEFAULT_LIGHT,
} from "../src/defaults.js";
import { resolveAppearance } from "../src/resolve.js";

const THEME_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "themes",
);

describe("resolveAppearance — defaults (no config)", () => {
  it("reproduces the stock cmux dark look when systemDark", () => {
    const a = resolveAppearance({ systemDark: true, themeDir: THEME_DIR });
    expect(a.name).toBe("Apple System Colors");
    expect(a.type).toBe("dark");
    expect(a.background).toBe(CWINMUX_DEFAULT_DARK.background);
    expect(a.foreground).toBe("#ffffff");
    expect(a.selectionBackground).toBe("#3f638b");
    expect(a.palette[4]).toBe("#0869cb");
    expect(a.fontFamily).toBe("Menlo");
    expect(a.fontSize).toBe(12);
    expect(a.backgroundOpacity).toBe(1);
  });

  it("reproduces the stock cmux light look when not systemDark", () => {
    const a = resolveAppearance({ systemDark: false, themeDir: THEME_DIR });
    expect(a.name).toBe("Apple System Colors Light");
    expect(a.type).toBe("light");
    expect(a.background).toBe(CWINMUX_DEFAULT_LIGHT.background);
    expect(a.foreground).toBe("#000000");
  });

  it("works without a themeDir (built-in defaults only)", () => {
    const a = resolveAppearance({ systemDark: true });
    expect(a.background).toBe(CWINMUX_DEFAULT_DARK.background);
    expect(a.palette).toHaveLength(16);
  });
});

describe("resolveAppearance — named theme from config", () => {
  it("loads a named theme from the catalog directory", () => {
    const a = resolveAppearance({
      systemDark: true,
      themeDir: THEME_DIR,
      configText: "theme = Monokai Pro",
    });
    expect(a.name).toBe("Monokai Pro");
    expect(a.background).toBe("#2d2a2e");
  });

  it("resolves light:/dark: split by scheme", () => {
    const cfg = "theme = light:Apple System Colors Light,dark:0x96f";
    expect(
      resolveAppearance({ systemDark: false, themeDir: THEME_DIR, configText: cfg }).name,
    ).toBe("Apple System Colors Light");
    expect(
      resolveAppearance({ systemDark: true, themeDir: THEME_DIR, configText: cfg }).name,
    ).toBe("0x96f");
  });

  it("falls back to the built-in default when the named theme is missing", () => {
    const a = resolveAppearance({
      systemDark: true,
      themeDir: THEME_DIR,
      configText: "theme = Does Not Exist",
    });
    expect(a.name).toBe("Apple System Colors");
  });
});

describe("resolveAppearance — precedence & overrides", () => {
  it("config color/palette overrides win over the theme", () => {
    const a = resolveAppearance({
      systemDark: true,
      themeDir: THEME_DIR,
      configText: [
        "theme = Monokai Pro",
        "background = #000000",
        "palette = 1=#123456",
        "font-family = JetBrains Mono",
        "font-size = 15",
        "background-opacity = 0.9",
      ].join("\n"),
    });
    expect(a.background).toBe("#000000");
    expect(a.palette[1]).toBe("#123456");
    // untouched slot still comes from Monokai Pro
    expect(a.palette[2]).toBe("#a9dc76");
    expect(a.fontFamily).toBe("JetBrains Mono");
    expect(a.fontSize).toBe(15);
    expect(a.backgroundOpacity).toBe(0.9);
  });

  it("applies contrast safety to an unreadable foreground override", () => {
    const a = resolveAppearance({
      systemDark: true,
      themeDir: THEME_DIR,
      configText: "background = #ffffff\nforeground = #f5f5f5",
    });
    // near-white fg on white bg fails AA → flipped to black
    expect(a.foreground).toBe("#000000");
    expect(a.type).toBe("light"); // type follows the resolved background
  });

  it("falls back to defaults on unparsable/empty config", () => {
    const a = resolveAppearance({ systemDark: true, themeDir: THEME_DIR, configText: "   " });
    expect(a.name).toBe("Apple System Colors");
  });
});
