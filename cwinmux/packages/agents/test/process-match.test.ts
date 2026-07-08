import { describe, it, expect } from "vitest";
import { basename, matchProcess, matchProcesses } from "../src/process-match.js";

describe("process-match", () => {
  it("matches a direct posix executable basename", () => {
    expect(matchProcess({ exe: "/usr/local/bin/claude" }, "posix")).toMatchObject({
      agentId: "claude",
      matchedOn: "exe",
    });
    expect(matchProcess({ exe: "codex" }, "posix")?.agentId).toBe("codex");
  });

  it("matches Windows .exe/.cmd basenames case-insensitively", () => {
    expect(matchProcess({ exe: "C:\\tools\\Claude.EXE" }, "win")?.agentId).toBe("claude");
    expect(matchProcess({ exe: "codex.cmd" }, "win")?.agentId).toBe("codex");
  });

  it("does NOT match a posix exe by wrong case", () => {
    expect(matchProcess({ exe: "Claude" }, "posix")).toBeNull();
  });

  it("scans argv when the exe is a runtime (node, npx, wsl.exe)", () => {
    expect(
      matchProcess({ exe: "/usr/bin/node", argv: ["node", "/opt/claude/cli.js", "--resume"] }, "posix"),
    ).toBeNull(); // cli.js basename is not a catalog token
    expect(matchProcess({ exe: "node", argv: ["node", "claude"] }, "posix")?.agentId).toBe("claude");
    expect(matchProcess({ exe: "npx", argv: ["npx", "codex", "resume"] }, "posix")?.agentId).toBe("codex");
    // wsl.exe -d Ubuntu claude → claude (the -d flag and its value are skipped;
    // "Ubuntu" is not a catalog token, "claude" is).
    expect(
      matchProcess({ exe: "wsl.exe", argv: ["wsl.exe", "-d", "Ubuntu", "claude"] }, "win")?.agentId,
    ).toBe("claude");
  });

  it("matches an agent launched as a JS entrypoint (claude.js)", () => {
    expect(matchProcess({ exe: "node", argv: ["node", "/x/claude.mjs"] }, "posix")?.agentId).toBe("claude");
  });

  it("skips flag tokens when scanning argv", () => {
    expect(matchProcess({ exe: "node", argv: ["node", "--enable-source-maps", "pi"] }, "posix")?.agentId).toBe("pi");
  });

  it("returns null for an unrelated process", () => {
    expect(matchProcess({ exe: "/usr/bin/vim" }, "posix")).toBeNull();
    expect(matchProcess({ exe: "node", argv: ["node", "server.js"] }, "posix")).toBeNull();
  });

  it("matchProcesses collects all matches", () => {
    const matches = matchProcesses(
      [{ exe: "claude" }, { exe: "vim" }, { exe: "codex" }],
      "posix",
    );
    expect(matches.map((m) => m.agentId).sort()).toEqual(["claude", "codex"]);
  });

  it("basename handles both separators and quotes", () => {
    expect(basename('"C:\\a\\b\\claude.exe"')).toBe("claude.exe");
    expect(basename("/a/b/claude")).toBe("claude");
  });
});
