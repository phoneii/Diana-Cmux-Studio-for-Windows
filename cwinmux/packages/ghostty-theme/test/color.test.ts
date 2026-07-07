import { describe, expect, it } from "vitest";
import {
  AA_BODY,
  contrastRatioHex,
  isLight,
  nearestSafeLightness,
  normalizeHex,
  parseHexColor,
  readableColor,
  shiftLightness,
  toHex,
} from "../src/color.js";

describe("parseHexColor / normalizeHex", () => {
  it("parses #rrggbb", () => {
    expect(parseHexColor("#1e1e1e")).toEqual({ red: 30, green: 30, blue: 30 });
  });

  it("parses shorthand #rgb", () => {
    expect(parseHexColor("#abc")).toEqual({ red: 170, green: 187, blue: 204 });
  });

  it("tolerates a bare hex without a leading hash", () => {
    expect(normalizeHex("fafafa")).toBe("#fafafa");
    expect(normalizeHex("ABC")).toBe("#aabbcc");
  });

  it("returns null for garbage", () => {
    expect(parseHexColor("not-a-color")).toBeNull();
    expect(normalizeHex(undefined)).toBeNull();
    expect(normalizeHex("")).toBeNull();
  });

  it("round-trips through toHex", () => {
    expect(toHex({ red: 255, green: 128, blue: 0 })).toBe("#ff8000");
  });
});

describe("luminance-based helpers", () => {
  it("classifies light vs dark backgrounds", () => {
    expect(isLight("#ffffff")).toBe(true);
    expect(isLight("#feffff")).toBe(true);
    expect(isLight("#1e1e1e")).toBe(false);
    expect(isLight("#000000")).toBe(false);
  });

  it("computes a WCAG contrast ratio (black on white = 21)", () => {
    expect(contrastRatioHex("#000000", "#ffffff")).toBeCloseTo(21, 1);
    expect(contrastRatioHex("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
  });
});

describe("readableColor", () => {
  it("keeps a color that already clears AA", () => {
    expect(readableColor("#ffffff", "#000000", "#ffffff")).toBe("#ffffff");
  });

  it("flips to a readable extreme when contrast is too low", () => {
    // light gray on white fails AA → should pick black
    expect(readableColor("#eeeeee", "#ffffff", "#eeeeee")).toBe("#000000");
    // dark gray on black fails AA → should pick white
    expect(readableColor("#111111", "#000000", "#111111")).toBe("#ffffff");
  });
});

describe("shiftLightness / nearestSafeLightness", () => {
  it("lightens and darkens toward the gamut extremes", () => {
    expect(shiftLightness("#808080", 1)).toBe("#ffffff");
    expect(shiftLightness("#808080", -1)).toBe("#000000");
  });

  it("finds a shade that clears the threshold", () => {
    const result = nearestSafeLightness("#777777", "#ffffff", AA_BODY);
    expect(result.hex).not.toBeNull();
    expect(contrastRatioHex(result.hex!, "#ffffff")).toBeGreaterThanOrEqual(AA_BODY);
  });

  it("returns the input unchanged when already safe", () => {
    expect(nearestSafeLightness("#000000", "#ffffff", AA_BODY).hex).toBe("#000000");
  });
});
