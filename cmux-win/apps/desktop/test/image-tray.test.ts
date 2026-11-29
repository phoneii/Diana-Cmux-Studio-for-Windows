import { describe, expect, it } from "vitest";
import { addToTray, fileName } from "../src/renderer/image-tray";

describe("image tray (owner 2026-11-29)", () => {
  it("keeps images only, newest first, without duplicates", () => {
    const one = addToTray([], [String.raw`C:\shots\a.png`, String.raw`C:\docs\notes.txt`], 1);
    expect(one.map((i) => i.path)).toEqual([String.raw`C:\shots\a.png`]);
    const two = addToTray(one, [String.raw`D:\b.JPG`, String.raw`c:\SHOTS\A.png`], 2);
    expect(two.map((i) => i.path)).toEqual([String.raw`D:\b.JPG`, String.raw`c:\SHOTS\A.png`]);
  });

  it("caps the list at 50", () => {
    const many = addToTray([], Array.from({ length: 60 }, (_, i) => `C:\\x\\${i}.png`), 1);
    expect(many).toHaveLength(50);
  });

  it("shows the file name from a Windows or posix path", () => {
    expect(fileName(String.raw`C:\Users\me\AppData\Roaming\DIANA\images\paste-1.png`)).toBe("paste-1.png");
    expect(fileName("/mnt/c/x/y.webp")).toBe("y.webp");
  });
});
