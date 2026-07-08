import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  generateBridgeScript,
  bridgeCommand,
  defaultBridgeInstallPath,
  AGENT_HOOK_METHOD,
  BRIDGE_MARKER,
} from "../src/hooks/bridge.js";
import type { InstallContext } from "../src/hooks/types.js";

describe("bridge", () => {
  it("generates a syntactically valid ES module (node --check)", () => {
    const script = generateBridgeScript();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cwinmux-bridge-"));
    const file = path.join(dir, "bridge.mjs");
    fs.writeFileSync(file, script, "utf8");
    // Throws (non-zero exit) if the module has a syntax error.
    expect(() => execFileSync(process.execPath, ["--check", file])).not.toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("carries the marker and posts the agent.hook method", () => {
    const script = generateBridgeScript();
    expect(script).toContain(BRIDGE_MARKER);
    expect(script).toContain(`method: "${AGENT_HOOK_METHOD}"`);
    // Honors the per-agent disable env var and the WSL relay fallback.
    expect(script).toContain("HOOKS_DISABLED");
    expect(script).toContain("relay.json");
  });

  it("builds a quoted hook command with agent + event", () => {
    const ctx: InstallContext = {
      platform: "posix",
      home: "/home/a",
      bridgePath: "/home/a/.cwinmux/hooks/cwinmux-bridge.mjs",
    };
    expect(bridgeCommand(ctx, "claude", "Stop")).toBe(
      'node "/home/a/.cwinmux/hooks/cwinmux-bridge.mjs" claude Stop',
    );
  });

  it("resolves the stable install path per world", () => {
    expect(defaultBridgeInstallPath({ platform: "posix", home: "/home/a" })).toBe(
      "/home/a/.cwinmux/hooks/cwinmux-bridge.mjs",
    );
    expect(defaultBridgeInstallPath({ platform: "win", home: "C:\\Users\\a" })).toBe(
      "C:\\Users\\a\\AppData\\Roaming\\cwinmux\\hooks\\cwinmux-bridge.mjs",
    );
    expect(defaultBridgeInstallPath({ platform: "win", home: "C:\\Users\\a" }, "D:\\data\\cwinmux")).toBe(
      "D:\\data\\cwinmux\\hooks\\cwinmux-bridge.mjs",
    );
  });
});
