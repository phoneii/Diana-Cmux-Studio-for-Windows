import { describe, expect, it } from "vitest";
import { cleanPaneName, paneName, titleTopic } from "../src/renderer/pane-name";

describe("pane names (owner 2026-11-29)", () => {
  it("names a Claude pane by the topic in its terminal title, keeping the account on the small line", () => {
    expect(paneName({ title: "✳ แชท cmux หายหลัง reset", label: "Claude B", role: "Delegated" }))
      .toEqual({ title: "แชท cmux หายหลัง reset", sub: "Claude B" });
    expect(paneName({ title: "◐ Fix tray", label: "Claude A" }).title).toBe("Fix tray");
  });

  it("a name the owner typed wins over the topic", () => {
    expect(paneName({ name: "ทดสอบ UX", title: "✳ something else", label: "Claude B" }))
      .toEqual({ title: "ทดสอบ UX", sub: "Claude B" });
  });

  it("plain shells keep their old name", () => {
    expect(titleTopic("powershell")).toBeNull();
    expect(titleTopic(String.raw`C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`)).toBeNull();
    expect(titleTopic("✳ Claude Code")).toBeNull();
    expect(paneName({ title: "powershell", label: "Claude B", role: "Delegated" })).toEqual({ title: "Claude B", sub: "Delegated" });
    expect(paneName({ title: "powershell" })).toEqual({ title: "powershell", sub: null });
  });

  it("cleans typed names to one short line", () => {
    expect(cleanPaneName("  a\r\nb  ")).toBe("a b");
    expect(cleanPaneName("x".repeat(80))).toHaveLength(60);
  });
});
