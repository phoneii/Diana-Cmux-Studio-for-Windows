import { describe, expect, it } from "vitest";
import { chord, toElectronAccelerator, windowsResolverBindings } from "../src/index.js";

describe("toElectronAccelerator", () => {
  it("converts common Windows chords", () => {
    expect(toElectronAccelerator(chord("ctrl+shift+p"))).toBe("Ctrl+Shift+P");
    expect(toElectronAccelerator(chord("ctrl+alt+shift+u"))).toBe("Ctrl+Alt+Shift+U");
    expect(toElectronAccelerator(chord("alt+f4"))).toBe("Alt+F4");
    expect(toElectronAccelerator(chord("f11"))).toBe("F11");
    expect(toElectronAccelerator(chord("ctrl+tab"))).toBe("Ctrl+Tab");
    expect(toElectronAccelerator(chord("ctrl+shift+return"))).toBe("Ctrl+Shift+Enter");
    expect(toElectronAccelerator(chord("alt+left"))).toBe("Alt+Left");
    expect(toElectronAccelerator(chord("ctrl+alt+down"))).toBe("Ctrl+Alt+Down");
    expect(toElectronAccelerator(chord("ctrl+="))).toBe("Ctrl+=");
    expect(toElectronAccelerator(chord("ctrl+-"))).toBe("Ctrl+-");
    expect(toElectronAccelerator(chord("ctrl+,"))).toBe("Ctrl+,");
    expect(toElectronAccelerator(chord("ctrl+."))).toBe("Ctrl+.");
    expect(toElectronAccelerator(chord("ctrl+["))).toBe("Ctrl+[");
    expect(toElectronAccelerator(chord("shift+tab"))).toBe("Shift+Tab");
    expect(toElectronAccelerator(chord("ctrl+1"))).toBe("Ctrl+1");
  });

  it("keeps Cmd for mac-sourced chords", () => {
    expect(toElectronAccelerator(chord("cmd+shift+t"))).toBe("Cmd+Shift+T");
  });

  it("returns null for unbound and two-stroke chords", () => {
    expect(toElectronAccelerator(null)).toBeNull();
    expect(toElectronAccelerator(chord(["g", "g"]))).toBeNull();
  });

  it("produces an accelerator for every single-stroke Windows default", () => {
    for (const binding of windowsResolverBindings()) {
      if (binding.chord.second) continue;
      const accelerator = toElectronAccelerator(binding.chord);
      expect(accelerator, binding.actionId).toBeTruthy();
    }
  });
});
