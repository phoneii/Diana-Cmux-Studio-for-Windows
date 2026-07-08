import { describe, expect, it } from "vitest";
import { isWindowsPath, isWslPath, winToWsl, wslToWin } from "../src/path.js";

describe("guards", () => {
  it("isWindowsPath", () => {
    expect(isWindowsPath("C:\\Users\\x")).toBe(true);
    expect(isWindowsPath("D:/data")).toBe(true);
    expect(isWindowsPath("\\\\wsl$\\Ubuntu\\home")).toBe(true);
    expect(isWindowsPath("\\\\server\\share")).toBe(true);
    expect(isWindowsPath("/home/u")).toBe(false);
    expect(isWindowsPath("relative\\path")).toBe(false);
  });
  it("isWslPath", () => {
    expect(isWslPath("/home/u")).toBe(true);
    expect(isWslPath("/mnt/c/x")).toBe(true);
    expect(isWslPath("//wsl$/x")).toBe(false);
    expect(isWslPath("C:\\x")).toBe(false);
  });
});

describe("winToWsl", () => {
  it("translates drive paths (any drive, lowercased)", () => {
    expect(winToWsl("C:\\Users\\x")).toBe("/mnt/c/Users/x");
    expect(winToWsl("D:\\data\\repo")).toBe("/mnt/d/data/repo");
    expect(winToWsl("C:\\")).toBe("/mnt/c");
    expect(winToWsl("C:/forward/slash")).toBe("/mnt/c/forward/slash");
  });
  it("preserves spaces in paths", () => {
    expect(winToWsl("C:\\Users\\John Doe\\My Project")).toBe("/mnt/c/Users/John Doe/My Project");
  });
  it("strips the distro root from a same-distro UNC path", () => {
    expect(winToWsl("\\\\wsl$\\Ubuntu\\home\\u", { distro: "Ubuntu" })).toBe("/home/u");
    expect(winToWsl("\\\\wsl.localhost\\Ubuntu\\home\\u", { distro: "Ubuntu" })).toBe("/home/u");
  });
  it("treats a UNC path as in-distro when no target distro is given", () => {
    expect(winToWsl("\\\\wsl$\\Debian\\srv\\app")).toBe("/srv/app");
  });
  it("is case-insensitive on the distro root and share spelling", () => {
    expect(winToWsl("\\\\WSL$\\ubuntu\\etc\\hosts", { distro: "Ubuntu" })).toBe("/etc/hosts");
  });
});

describe("wslToWin", () => {
  it("translates /mnt/<drive> to a drive path (uppercased)", () => {
    expect(wslToWin("/mnt/c/Users/x")).toBe("C:\\Users\\x");
    expect(wslToWin("/mnt/d/data")).toBe("D:\\data");
    expect(wslToWin("/mnt/c")).toBe("C:\\");
  });
  it("translates a distro-rooted path to a \\\\wsl$ UNC path", () => {
    expect(wslToWin("/home/u/project", { distro: "Ubuntu" })).toBe("\\\\wsl$\\Ubuntu\\home\\u\\project");
  });
  it("returns a distro-rooted path unchanged without a distro", () => {
    expect(wslToWin("/home/u")).toBe("/home/u");
  });
});

describe("round-trip", () => {
  it("drive paths survive win → wsl → win", () => {
    expect(wslToWin(winToWsl("C:\\Users\\dev\\repo"))).toBe("C:\\Users\\dev\\repo");
  });
  it("distro paths survive wsl → win → wsl", () => {
    const win = wslToWin("/home/u/x", { distro: "Ubuntu" });
    expect(winToWsl(win, { distro: "Ubuntu" })).toBe("/home/u/x");
  });
});
