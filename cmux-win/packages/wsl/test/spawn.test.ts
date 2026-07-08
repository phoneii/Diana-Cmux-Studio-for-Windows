import { describe, expect, it } from "vitest";
import { buildWslExec, buildWslSpawn } from "../src/spawn.js";

describe("buildWslSpawn", () => {
  it("no options → bare `wsl.exe` (default distro, interactive)", () => {
    expect(buildWslSpawn()).toEqual({ file: "wsl.exe", args: [] });
  });
  it("selects a distro", () => {
    expect(buildWslSpawn({ distro: "Ubuntu" })).toEqual({ file: "wsl.exe", args: ["-d", "Ubuntu"] });
  });
  it("adds --cd for a posix cwd", () => {
    expect(buildWslSpawn({ distro: "Ubuntu", posixCwd: "/home/u/x" })).toEqual({
      file: "wsl.exe",
      args: ["-d", "Ubuntu", "--cd", "/home/u/x"],
    });
  });
  it("appends an exec-form command after --", () => {
    expect(buildWslSpawn({ distro: "Ubuntu", command: ["echo", "hi"] })).toEqual({
      file: "wsl.exe",
      args: ["-d", "Ubuntu", "--", "echo", "hi"],
    });
  });
  it("combines distro + cwd + command in order", () => {
    expect(
      buildWslSpawn({ distro: "Debian", posixCwd: "/srv", command: ["ls", "-la"] }),
    ).toEqual({ file: "wsl.exe", args: ["-d", "Debian", "--cd", "/srv", "--", "ls", "-la"] });
  });
  it("ignores empty distro/cwd/command", () => {
    expect(buildWslSpawn({ distro: "", posixCwd: "", command: [] })).toEqual({
      file: "wsl.exe",
      args: [],
    });
  });
});

describe("buildWslExec", () => {
  it("wraps a script in `-- sh -c`", () => {
    expect(buildWslExec("Ubuntu", "echo hi")).toEqual({
      file: "wsl.exe",
      args: ["-d", "Ubuntu", "--", "sh", "-c", "echo hi"],
    });
  });
});
