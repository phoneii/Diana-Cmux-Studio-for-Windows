import { describe, it, expect } from "vitest";
import {
  buildCmdArgs,
  buildDefaultArgs,
  buildGitBashArgs,
  buildPosixArgs,
  buildPowershellArgs,
  buildPwshArgs,
  buildWslArgs,
  isPosixPath,
} from "../src/lib/args.js";

describe("isPosixPath", () => {
  it("recognizes a POSIX absolute path", () => {
    expect(isPosixPath("/home/user/project")).toBe(true);
  });

  it("rejects a Win32 drive path", () => {
    expect(isPosixPath("C:\\Users\\me")).toBe(false);
  });

  it("rejects a UNC path (double leading slash)", () => {
    expect(isPosixPath("//server/share")).toBe(false);
    expect(isPosixPath("\\\\server\\share")).toBe(false);
  });

  it("rejects a relative path", () => {
    expect(isPosixPath("relative/path")).toBe(false);
  });
});

describe("buildWslArgs", () => {
  it("emits -d and --cd when both distro and posixCwd are given", () => {
    expect(buildWslArgs("Ubuntu", "/home/me")).toEqual(["-d", "Ubuntu", "--cd", "/home/me"]);
  });

  it("emits only -d when just a distro is given", () => {
    expect(buildWslArgs("Ubuntu")).toEqual(["-d", "Ubuntu"]);
  });

  it("emits only --cd when just a cwd is given", () => {
    expect(buildWslArgs(undefined, "/home/me")).toEqual(["--cd", "/home/me"]);
  });

  it("emits nothing when neither is given", () => {
    expect(buildWslArgs()).toEqual([]);
  });
});

describe("per-shell arg builders", () => {
  it("pwsh / powershell start clean with -NoLogo", () => {
    expect(buildPwshArgs()).toEqual(["-NoLogo"]);
    expect(buildPowershellArgs()).toEqual(["-NoLogo"]);
  });

  it("cmd keeps the window open with /K", () => {
    expect(buildCmdArgs()).toEqual(["/K"]);
  });

  it("git-bash launches an interactive login shell", () => {
    expect(buildGitBashArgs()).toEqual(["-i", "-l"]);
  });

  it("posix takes no default args", () => {
    expect(buildPosixArgs()).toEqual([]);
  });
});

describe("buildDefaultArgs", () => {
  it("dispatches per shell kind", () => {
    expect(buildDefaultArgs("pwsh")).toEqual(["-NoLogo"]);
    expect(buildDefaultArgs("powershell")).toEqual(["-NoLogo"]);
    expect(buildDefaultArgs("cmd")).toEqual(["/K"]);
    expect(buildDefaultArgs("git-bash")).toEqual(["-i", "-l"]);
    expect(buildDefaultArgs("posix")).toEqual([]);
  });

  it("passes distro/cwd through for wsl", () => {
    expect(buildDefaultArgs("wsl", { distro: "Debian", posixCwd: "/srv" })).toEqual([
      "-d",
      "Debian",
      "--cd",
      "/srv",
    ]);
  });
});
