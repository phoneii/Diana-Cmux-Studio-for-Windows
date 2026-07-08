import { describe, expect, it } from "vitest";
import {
  ACTIONS,
  ARROW_DOWN,
  ARROW_LEFT,
  chord,
  formatConfigBinding,
  formatConfigStroke,
  isUnboundConfigToken,
  parseConfigBinding,
  parseConfigStroke,
} from "../src/index.js";

describe("parseConfigStroke", () => {
  it("parses a plain cmd chord", () => {
    expect(parseConfigStroke("cmd+shift+t")).toEqual({
      key: "t",
      command: true,
      shift: true,
      option: false,
      control: false,
    });
  });

  it("accepts all cmux modifier synonyms", () => {
    for (const token of ["cmd", "command", "⌘"]) {
      expect(parseConfigStroke(`${token}+a`)?.command).toBe(true);
    }
    for (const token of ["opt", "option", "alt", "⌥"]) {
      expect(parseConfigStroke(`${token}+a`)?.option).toBe(true);
    }
    for (const token of ["ctrl", "control", "ctl", "⌃"]) {
      expect(parseConfigStroke(`${token}+a`)?.control).toBe(true);
    }
    expect(parseConfigStroke("shift+a")?.shift).toBe(true);
    expect(parseConfigStroke("⇧+a")?.shift).toBe(true);
  });

  it("is modifier-order-insensitive", () => {
    expect(parseConfigStroke("ctrl+shift+w")).toEqual(parseConfigStroke("shift+ctrl+w"));
  });

  it("normalizes key token aliases exactly like cmux", () => {
    expect(parseConfigStroke("cmd+left")?.key).toBe(ARROW_LEFT);
    expect(parseConfigStroke("cmd+arrowleft")?.key).toBe(ARROW_LEFT);
    expect(parseConfigStroke(`cmd+${ARROW_LEFT}`)?.key).toBe(ARROW_LEFT);
    expect(parseConfigStroke("cmd+down")?.key).toBe(ARROW_DOWN);
    expect(parseConfigStroke("cmd+return")?.key).toBe("\r");
    expect(parseConfigStroke("cmd+enter")?.key).toBe("\r");
    expect(parseConfigStroke("shift+tab")?.key).toBe("\t");
    expect(parseConfigStroke("cmd+plus")?.key).toBe("=");
    expect(parseConfigStroke("cmd+equals")?.key).toBe("=");
    expect(parseConfigStroke("cmd+minus")?.key).toBe("-");
    expect(parseConfigStroke("cmd+comma")?.key).toBe(",");
    expect(parseConfigStroke("cmd+period")?.key).toBe(".");
    expect(parseConfigStroke("ctrl+f11")?.key).toBe("f11");
    expect(parseConfigStroke("cmd+space")?.key).toBe("space");
    expect(parseConfigStroke("cmd+volumeup")?.key).toBe("media.volumeUp");
  });

  it("uppercases nothing and rejects junk", () => {
    expect(parseConfigStroke("cmd+T")?.key).toBe("t");
    expect(parseConfigStroke("meta+t")).toBeNull();
    expect(parseConfigStroke("cmd+notakey")).toBeNull();
    expect(parseConfigStroke("cmd+f21")).toBeNull();
    expect(parseConfigStroke("")).toBeNull();
    expect(parseConfigStroke("cmd+")).toBeNull();
  });
});

describe("parseConfigBinding", () => {
  it("treats cmux unbound tokens as unbound", () => {
    for (const token of ["", "none", "clear", "unbound", "disabled", " None "]) {
      expect(isUnboundConfigToken(token)).toBe(true);
      expect(parseConfigBinding(token)).toBeNull();
    }
    expect(parseConfigBinding(null)).toBeNull();
    expect(parseConfigBinding([])).toBeNull();
    expect(parseConfigBinding(["none"])).toBeNull();
  });

  it("parses two-stroke chords from arrays", () => {
    const parsed = parseConfigBinding(["g", "g"], { allowBareFirstStroke: true });
    expect(parsed).toEqual({
      first: { key: "g", command: false, shift: false, option: false, control: false },
      second: { key: "g", command: false, shift: false, option: false, control: false },
    });
  });

  it("rejects bare first strokes unless allowed (space excepted, like cmux)", () => {
    expect(parseConfigBinding("j")).toBeUndefined();
    expect(parseConfigBinding("j", { allowBareFirstStroke: true })).not.toBeUndefined();
    expect(parseConfigBinding("space")).not.toBeUndefined();
    expect(parseConfigBinding("shift+tab")).not.toBeUndefined();
  });

  it("accepts bare F-keys for any action (documented cwinmux relaxation)", () => {
    expect(parseConfigBinding("f11")).toEqual({
      first: { key: "f11", command: false, shift: false, option: false, control: false },
    });
  });

  it("rejects a malformed second stroke instead of degrading to a single stroke", () => {
    expect(parseConfigBinding(["cmd+g", "garbage+key"])).toBeUndefined();
    expect(parseConfigBinding(["cmd+g", "cmd+g", "cmd+g"])).toBeUndefined();
  });

  it("parses the Settings-recorder object form", () => {
    expect(
      parseConfigBinding({ first: { key: "t", command: true, shift: true } }),
    ).toEqual({ first: { key: "t", command: true, shift: true, option: false, control: false } });
    // empty primary key is the explicit unbound marker
    expect(parseConfigBinding({ first: { key: "" } })).toBeNull();
    // bare first stroke rejected in object form too
    expect(parseConfigBinding({ first: { key: "j" } })).toBeUndefined();
    // chord object form
    expect(
      parseConfigBinding(
        { first: { key: "g" }, second: { key: "g" } },
        { allowBareFirstStroke: true },
      ),
    ).toEqual({
      first: { key: "g", command: false, shift: false, option: false, control: false },
      second: { key: "g", command: false, shift: false, option: false, control: false },
    });
  });
});

describe("format round-trips (cmux.json fidelity)", () => {
  it("round-trips every macOS default byte-for-byte in cmux style", () => {
    for (const action of ACTIONS) {
      if (action.macDefault === null) continue;
      const parsed = parseConfigBinding(action.macDefault, {
        allowBareFirstStroke: action.allowsBareFirstStroke ?? false,
      });
      expect(parsed, action.id).not.toBeNull();
      expect(parsed, action.id).not.toBeUndefined();
      const formatted = formatConfigBinding(parsed as NonNullable<typeof parsed>, "cmux");
      expect(formatted, action.id).toEqual(action.macDefault);
    }
  });

  it("emits Swift configString modifier order (cmd, shift, opt, ctrl) in cmux style", () => {
    expect(formatConfigStroke(chord("ctrl+shift+cmd+opt+d").first, "cmux")).toBe("cmd+shift+opt+ctrl+d");
    // a Windows chord written to cmux.json stays parseable by macOS cmux
    expect(formatConfigStroke(chord("ctrl+shift+w").first, "cmux")).toBe("shift+ctrl+w");
  });

  it("emits windows style with ctrl,alt,shift order, alt token, and arrow words", () => {
    expect(formatConfigStroke(chord("alt+shift+=").first, "windows")).toBe("alt+shift+=");
    expect(formatConfigStroke(chord("ctrl+alt+left").first, "windows")).toBe("ctrl+alt+left");
    expect(formatConfigStroke(chord("ctrl+shift+return").first, "windows")).toBe("ctrl+shift+return");
  });

  it("windows style round-trips to the same chord", () => {
    for (const spec of ["ctrl+alt+shift+u", "alt+f4", "ctrl+tab", "ctrl+.", "shift+f2", "ctrl+alt+down"]) {
      const parsed = chord(spec);
      const reparsed = chord(formatConfigStroke(parsed.first, "windows"));
      expect(reparsed).toEqual(parsed);
    }
  });

  it("formats unbound as empty string and chords as arrays", () => {
    expect(formatConfigBinding(null)).toBe("");
    expect(formatConfigBinding(chord(["g", "g"]))).toEqual(["g", "g"]);
  });
});
