import { describe, expect, it } from "vitest";
import { isCopyChord } from "../src/renderer/copy-chord";

const key = (over: Partial<KeyboardEvent>): KeyboardEvent =>
  ({ type: "keydown", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false, code: "KeyC", key: "c", ...over }) as KeyboardEvent;

describe("copy from a terminal pane (owner 2026-12-06)", () => {
  it("Ctrl+C copies when text is selected, and interrupts when nothing is", () => {
    expect(isCopyChord(key({}), true)).toBe(true);
    expect(isCopyChord(key({}), false)).toBe(false);
  });

  it("Ctrl+Shift+C always copies (Windows Terminal), also on the Thai layout", () => {
    expect(isCopyChord(key({ shiftKey: true, key: "C" }), false)).toBe(true);
    expect(isCopyChord(key({ key: "แ" }), true)).toBe(true); // Thai layout: same physical key
  });

  it("leaves other chords alone", () => {
    expect(isCopyChord(key({ altKey: true }), true)).toBe(false);
    expect(isCopyChord(key({ ctrlKey: false }), true)).toBe(false);
    expect(isCopyChord(key({ code: "KeyV", key: "v" }), true)).toBe(false);
  });
});
