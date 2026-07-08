import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  generateBridgeScript,
  bridgeCommand,
  defaultBridgeInstallPath,
  bridgeCmdPath,
  bridgeShPath,
  generateBridgeCmdShim,
  generateBridgeShShim,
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

  it("Windows hook command invokes the .cmd shim (no system node needed)", () => {
    const ctx: InstallContext = {
      platform: "win",
      home: "C:\\Users\\a",
      bridgePath: "C:\\Users\\a\\AppData\\Roaming\\cwinmux\\hooks\\cwinmux-bridge.mjs",
    };
    const cmd = bridgeCommand(ctx, "codex", "Stop");
    expect(cmd).toBe(
      '"C:\\Users\\a\\AppData\\Roaming\\cwinmux\\hooks\\cwinmux-bridge.cmd" codex Stop',
    );
    // The whole point of the M8 fix: no `node` in the Windows command.
    expect(cmd).not.toMatch(/(^|\s)node\s/);
    // The marker still matches the command for ownership detection.
    expect(cmd).toContain(BRIDGE_MARKER);
  });

  it("derives sibling shim paths and generates Electron-as-node shims", () => {
    const mjs = "C:\\Users\\a\\AppData\\Roaming\\cwinmux\\hooks\\cwinmux-bridge.mjs";
    expect(bridgeCmdPath(mjs)).toBe(
      "C:\\Users\\a\\AppData\\Roaming\\cwinmux\\hooks\\cwinmux-bridge.cmd",
    );
    expect(bridgeShPath("/home/a/.cwinmux/hooks/cwinmux-bridge.mjs")).toBe(
      "/home/a/.cwinmux/hooks/cwinmux-bridge.sh",
    );
    const cmdShim = generateBridgeCmdShim("C:\\App\\electron.exe", mjs);
    expect(cmdShim).toContain("ELECTRON_RUN_AS_NODE=1");
    expect(cmdShim).toContain("C:\\App\\electron.exe");
    expect(cmdShim).toContain(mjs);
    const shShim = generateBridgeShShim("/opt/app/electron", "/home/a/.cwinmux/hooks/cwinmux-bridge.mjs");
    expect(shShim).toContain("ELECTRON_RUN_AS_NODE=1 exec");
    expect(shShim).toContain("/opt/app/electron");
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
