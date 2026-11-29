import { expect, it } from "vitest";
import { terminalPreferences } from "../src/renderer/terminal-preferences";

it("restores defaults when terminal overrides are removed", () => {
  const options = terminalPreferences({ fontFamily: null, fontSize: null, scrollback: null });
  expect(options.fontSize).toBe(13);
  expect(options.scrollback).toBe(10_000);
  expect(options.fontFamily).toContain("Consolas");
});

it("applies valid explicit terminal settings including zero scrollback", () => {
  expect(terminalPreferences({ fontFamily: "Consolas", fontSize: 19, scrollback: 0 }))
    .toEqual({ fontFamily: "Consolas", fontSize: 19, scrollback: 0, lineHeight: 1.35, smoothScrollDuration: 120 });
});

it("bounds invalid xterm dimensions and memory-sensitive history", () => {
  expect(terminalPreferences({ fontFamily: null, fontSize: -5, scrollback: -1 })).toMatchObject({ fontSize: 6, scrollback: 0 });
  expect(terminalPreferences({ fontFamily: null, fontSize: 1000, scrollback: 1e12 })).toMatchObject({ fontSize: 48, scrollback: 100_000 });
});

it("scrolls smoothly instead of jumping", () => {
  expect(terminalPreferences({ fontFamily: null, fontSize: null, scrollback: null }).smoothScrollDuration).toBeGreaterThan(0);
});
