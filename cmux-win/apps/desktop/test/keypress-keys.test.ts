import { describe, expect, it } from "vitest";
import { keypressOnlyText } from "../src/renderer/keypress-keys";

// A keydown as Chromium reports it on Windows. Thai (0x41E) Kedmanee and en-US
// share the physical code; only `key` differs.
function keydown(over: Partial<KeyboardEvent> & { code: string; key: string; keyCode: number }): KeyboardEvent {
  return {
    type: "keydown",
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    ...over,
  } as KeyboardEvent;
}

describe("keypressOnlyText: keys xterm 6 only sends on keypress", () => {
  it("sends Space on keydown, English and Thai layout", () => {
    expect(keypressOnlyText(keydown({ code: "Space", key: " ", keyCode: 32 }))).toBe(" ");
    expect(keypressOnlyText(keydown({ code: "Space", key: " ", keyCode: 32, shiftKey: true }))).toBe(" ");
  });

  it("sends Shift+letter capitals on keydown (English layout)", () => {
    expect(keypressOnlyText(keydown({ code: "KeyA", key: "A", keyCode: 65, shiftKey: true }))).toBe("A");
    expect(keypressOnlyText(keydown({ code: "KeyZ", key: "Z", keyCode: 90, shiftKey: true }))).toBe("Z");
    // Caps Lock capitals take the same keypress-only path in xterm.
    expect(keypressOnlyText(keydown({ code: "KeyQ", key: "Q", keyCode: 81 }))).toBe("Q");
  });

  it("leaves keys xterm already sends on keydown alone", () => {
    expect(keypressOnlyText(keydown({ code: "KeyA", key: "a", keyCode: 65 }))).toBeNull();
    // Thai layout: Shift+KeyA is ฤ, plain KeyD is ก - both go out on keydown already.
    expect(keypressOnlyText(keydown({ code: "KeyA", key: "ฤ", keyCode: 65, shiftKey: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "KeyD", key: "ก", keyCode: 68 }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "Digit1", key: "!", keyCode: 49, shiftKey: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "Enter", key: "Enter", keyCode: 13 }))).toBeNull();
  });

  it("never touches Shift alone, chords, AltGr or IME composition", () => {
    expect(keypressOnlyText(keydown({ code: "ShiftLeft", key: "Shift", keyCode: 16, shiftKey: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "Space", key: " ", keyCode: 32, ctrlKey: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "KeyA", key: "A", keyCode: 65, shiftKey: true, ctrlKey: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "KeyA", key: "A", keyCode: 65, shiftKey: true, altKey: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "Space", key: " ", keyCode: 32, metaKey: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "Space", key: " ", keyCode: 32, isComposing: true }))).toBeNull();
    expect(keypressOnlyText(keydown({ code: "Space", key: "Process", keyCode: 229 }))).toBeNull();
  });

  it("only acts on keydown", () => {
    expect(keypressOnlyText(keydown({ type: "keypress", code: "Space", key: " ", keyCode: 32 }))).toBeNull();
    expect(keypressOnlyText(keydown({ type: "keyup", code: "KeyA", key: "A", keyCode: 65, shiftKey: true }))).toBeNull();
  });
});
