import { describe, expect, it } from "vitest";
import { addToTray, fileName, paneImages } from "../src/renderer/image-tray";

const A = String.raw`C:\shots\a.png`;

describe("pane pictures (owner 2026-11-29)", () => {
  it("keeps images only, newest first, without duplicates", () => {
    const one = addToTray([], "surface:1", [A, String.raw`C:\docs\notes.txt`], 1);
    expect(one.map((i) => i.path)).toEqual([A]);
    const two = addToTray(one, "surface:1", [String.raw`D:\b.JPG`, String.raw`c:\SHOTS\A.png`], 2);
    expect(two.map((i) => i.path)).toEqual([String.raw`D:\b.JPG`, String.raw`c:\SHOTS\A.png`]);
  });

  it("lists each picture under the pane it went to", () => {
    let list = addToTray([], "surface:1", [A], 1);
    list = addToTray(list, "surface:2", [A, String.raw`C:\shots\b.png`], 2);
    expect(paneImages(list, "surface:1").map((i) => i.path)).toEqual([A]);
    expect(paneImages(list, "surface:2")).toHaveLength(2);
    expect(paneImages(list, "surface:3")).toEqual([]);
  });

  it("caps each pane at 30 without touching other panes", () => {
    const other = addToTray([], "surface:9", [A], 1);
    const many = addToTray(other, "surface:1", Array.from({ length: 40 }, (_, i) => `D:/x/${i}.png`), 2);
    expect(paneImages(many, "surface:1")).toHaveLength(30);
    expect(paneImages(many, "surface:9")).toHaveLength(1);
  });

  it("shows the file name from a Windows or posix path", () => {
    expect(fileName(String.raw`C:\Users\me\AppData\Roaming\DIANA\images\paste-1.png`)).toBe("paste-1.png");
    expect(fileName("/mnt/c/x/y.webp")).toBe("y.webp");
  });
});
