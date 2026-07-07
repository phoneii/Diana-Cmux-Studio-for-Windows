import { describe, expect, it } from "vitest";
import {
  parseGhosttyConfig,
  resolveThemeName,
  splitThemeDirective,
} from "../src/config.js";

describe("resolveThemeName — light:/dark: split syntax", () => {
  it("selects the matching side", () => {
    const raw = "light:Apple System Colors Light,dark:Apple System Colors";
    expect(resolveThemeName(raw, false)).toBe("Apple System Colors Light");
    expect(resolveThemeName(raw, true)).toBe("Apple System Colors");
  });

  it("returns a bare (unscoped) value for both schemes", () => {
    expect(resolveThemeName("Dracula", true)).toBe("Dracula");
    expect(resolveThemeName("Dracula", false)).toBe("Dracula");
  });

  it("falls back across sides when one is missing", () => {
    expect(resolveThemeName("dark:Nord", false)).toBe("Nord");
    expect(resolveThemeName("light:Solarized", true)).toBe("Solarized");
  });

  it("prefers a scheme match over an unscoped fallback", () => {
    expect(resolveThemeName("Base,dark:Special", true)).toBe("Special");
    expect(resolveThemeName("Base,dark:Special", false)).toBe("Base");
  });

  it("splitThemeDirective exposes both sides", () => {
    expect(
      splitThemeDirective("light:L,dark:D"),
    ).toEqual({ light: "L", dark: "D" });
  });
});

describe("parseGhosttyConfig", () => {
  it("parses font, colors, opacity and palette overrides", () => {
    const cfg = parseGhosttyConfig(
      [
        "font-family = JetBrains Mono",
        "font-size = 14",
        'theme = "Dracula"',
        "background = #282a36",
        "foreground = f8f8f2",
        "cursor-color = #ffffff",
        "selection-background = #44475a",
        "background-opacity = 0.85",
        "palette = 1=#ff5555",
        "palette = 2=00ff00",
      ].join("\n"),
    );
    expect(cfg.fontFamily).toBe("JetBrains Mono");
    expect(cfg.fontSize).toBe(14);
    expect(cfg.theme).toBe("Dracula");
    expect(cfg.background).toBe("#282a36");
    expect(cfg.foreground).toBe("#f8f8f2");
    expect(cfg.cursorColor).toBe("#ffffff");
    expect(cfg.selectionBackground).toBe("#44475a");
    expect(cfg.backgroundOpacity).toBe(0.85);
    expect(cfg.palette[1]).toBe("#ff5555");
    expect(cfg.palette[2]).toBe("#00ff00");
  });

  it("clamps background-opacity to 0..1", () => {
    expect(parseGhosttyConfig("background-opacity = 2").backgroundOpacity).toBe(1);
    expect(parseGhosttyConfig("background-opacity = -1").backgroundOpacity).toBe(0);
  });

  it("records the split theme sides", () => {
    const cfg = parseGhosttyConfig("theme = light:L,dark:D");
    expect(cfg.themeLight).toBe("L");
    expect(cfg.themeDark).toBe("D");
  });

  it("tolerates unknown keys, comments, blanks and a BOM", () => {
    const cfg = parseGhosttyConfig(
      "﻿# my config\n\nwindow-padding-x = 8\nfont-size = 13\n",
    );
    expect(cfg.fontSize).toBe(13);
    expect(cfg.raw["window-padding-x"]).toBe("8");
    expect(cfg.background).toBeUndefined();
  });

  it("ignores invalid numeric and color values", () => {
    const cfg = parseGhosttyConfig("font-size = huge\nbackground = notacolor");
    expect(cfg.fontSize).toBeUndefined();
    expect(cfg.background).toBeUndefined();
  });
});
