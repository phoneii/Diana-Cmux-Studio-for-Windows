import { describe, it, expect } from "vitest";
import { planInstall } from "../src/hooks/planner.js";
import { BRIDGE_MARKER } from "../src/hooks/bridge.js";
import type { InstallContext } from "../src/hooks/types.js";

const posixCtx: InstallContext = {
  platform: "posix",
  home: "/home/a",
  bridgePath: "/home/a/.cwinmux/hooks/cwinmux-bridge.mjs",
};
const winCtx: InstallContext = {
  platform: "win",
  home: "C:\\Users\\a",
  bridgePath: "C:\\Users\\a\\AppData\\Roaming\\cwinmux\\hooks\\cwinmux-bridge.mjs",
};

describe("planInstall", () => {
  it("plans Claude settings.json with one json-hooks edit covering all events", () => {
    const plan = planInstall("claude", posixCtx);
    expect(plan.edits).toHaveLength(1);
    const edit = plan.edits[0]!;
    expect(edit.role).toBe("settings");
    expect(edit.path).toBe("/home/a/.claude/settings.json");
    expect(edit.format).toBe("json");
    expect(edit.marker).toBe(BRIDGE_MARKER);
    expect(edit.mutation.kind).toBe("json-hooks");
    if (edit.mutation.kind === "json-hooks") {
      const events = edit.mutation.entries.map((e) => e.event);
      expect(events).toEqual(
        expect.arrayContaining(["SessionStart", "Stop", "SubagentStop", "Notification", "PreToolUse", "PostToolUse"]),
      );
      const pre = edit.mutation.entries.find((e) => e.event === "PreToolUse")!;
      expect(pre.matcher).toBe("AskUserQuestion");
      expect(pre.command).toContain(posixCtx.bridgePath);
      expect(pre.command).toContain("claude PreToolUse");
      // Claude commands carry no per-hook timeout.
      expect(pre.timeoutMs).toBeUndefined();
    }
  });

  it("plans Codex with hooks.json (timeouts) + config.toml flag", () => {
    const plan = planInstall("codex", posixCtx);
    expect(plan.edits.map((e) => e.role).sort()).toEqual(["hooks", "toml-flag"]);
    const hooks = plan.edits.find((e) => e.role === "hooks")!;
    expect(hooks.path).toBe("/home/a/.codex/hooks.json");
    if (hooks.mutation.kind === "json-hooks") {
      const perm = hooks.mutation.entries.find((e) => e.event === "PermissionRequest")!;
      expect(perm.timeoutMs).toBe(120_000); // long timeout for approval waits
      const stop = hooks.mutation.entries.find((e) => e.event === "Stop")!;
      expect(stop.timeoutMs).toBe(10_000);
    }
    const toml = plan.edits.find((e) => e.role === "toml-flag")!;
    expect(toml.path).toBe("/home/a/.codex/config.toml");
    expect(toml.mutation).toMatchObject({ kind: "toml-flag", key: "hooks", value: true });
    expect(plan.note).toMatch(/config\.toml/);
  });

  it("plans Pi as a generated extension write-file carrying the marker", () => {
    const plan = planInstall("pi", posixCtx);
    expect(plan.edits).toHaveLength(1);
    const edit = plan.edits[0]!;
    expect(edit.path).toBe("/home/a/.pi/agent/extensions/cmux-session.ts");
    expect(edit.format).toBe("extension-ts");
    if (edit.mutation.kind === "write-file") {
      expect(edit.mutation.content).toContain("cwinmux-agent-hook");
      expect(edit.mutation.content).toContain(posixCtx.bridgePath);
    }
  });

  it("resolves Windows paths in the plan", () => {
    const plan = planInstall("claude", winCtx);
    expect(plan.edits[0]!.path).toBe("C:\\Users\\a\\.claude\\settings.json");
    if (plan.edits[0]!.mutation.kind === "json-hooks") {
      // M8 Windows-native bridge fix: the hook command runs the .cmd shim (via
      // bundled Electron), NOT `node "<mjs>"` — no system node required.
      const cmd = plan.edits[0]!.mutation.entries[0]!.command;
      expect(cmd).toContain("C:\\Users\\a\\AppData\\Roaming\\cwinmux\\hooks\\cwinmux-bridge.cmd");
      expect(cmd).not.toMatch(/(^|\s)node\s/);
    }
  });

  it("returns an empty plan (with a note) for a detection-only stub (aider)", () => {
    const plan = planInstall("aider", posixCtx);
    expect(plan.edits).toHaveLength(0);
    expect(plan.note).toMatch(/detection-only/);
  });

  it("throws for an unknown agent", () => {
    expect(() => planInstall("does-not-exist", posixCtx)).toThrow(/Unknown agent/);
  });

  // ── M8 catalog fill: one fixture per newly hook-capable agent ─────────────

  it("Gemini plans a nested json settings.json edit with a 10s timeout", () => {
    const plan = planInstall("gemini", posixCtx);
    expect(plan.edits).toHaveLength(1);
    const edit = plan.edits[0]!;
    expect(edit.path).toBe("/home/a/.gemini/settings.json");
    if (edit.mutation.kind === "json-hooks") {
      expect(edit.mutation.style ?? "nested").toBe("nested");
      const ev = edit.mutation.entries.find((e) => e.event === "AfterAgent")!;
      expect(ev.command).toContain(posixCtx.bridgePath);
      expect(ev.timeoutMs).toBe(10_000);
    }
  });

  it("Cursor plans a FLAT hooks.json edit with version 1 and no timeout", () => {
    const plan = planInstall("cursor", posixCtx);
    const edit = plan.edits[0]!;
    expect(edit.path).toBe("/home/a/.cursor/hooks.json");
    if (edit.mutation.kind === "json-hooks") {
      expect(edit.mutation.style).toBe("flat");
      expect(edit.mutation.version).toBe(1);
      expect(edit.mutation.entries[0]!.timeoutMs).toBeUndefined();
      expect(edit.mutation.entries.map((e) => e.event)).toContain("beforeSubmitPrompt");
    }
  });

  it("Kimi plans a marker-fenced TOML [[hooks]] block", () => {
    const plan = planInstall("kimi", posixCtx);
    const edit = plan.edits[0]!;
    expect(edit.path).toBe("/home/a/.kimi-code/config.toml");
    expect(edit.format).toBe("toml");
    if (edit.mutation.kind === "block") {
      expect(edit.mutation.body).toContain("[[hooks]]");
      expect(edit.mutation.body).toContain('event = "SessionStart"');
      expect(edit.mutation.beginMarker).toContain("kimi");
    }
  });

  it("Rovo Dev plans a marker-fenced YAML hooks block", () => {
    const plan = planInstall("rovodev", posixCtx);
    const edit = plan.edits[0]!;
    expect(edit.path).toBe("/home/a/.rovodev/config.yml");
    expect(edit.format).toBe("yaml");
    if (edit.mutation.kind === "block") {
      expect(edit.mutation.body).toContain("hooks:");
      expect(edit.mutation.body).toContain("on_complete:");
    }
  });

  it("OpenCode plans two generated JS plugins (session + feed)", () => {
    const plan = planInstall("opencode", posixCtx);
    expect(plan.edits).toHaveLength(2);
    const paths = plan.edits.map((e) => e.path).sort();
    expect(paths).toEqual([
      "/home/a/.config/opencode/plugins/cwinmux-feed.js",
      "/home/a/.config/opencode/plugins/cwinmux-session.js",
    ]);
    for (const edit of plan.edits) {
      expect(edit.mutation.kind).toBe("write-file");
    }
  });

  it("OMP resolves under PI_CODING_AGENT_DIR when set", () => {
    const plan = planInstall("omp", { ...posixCtx, env: { PI_CODING_AGENT_DIR: "/opt/omp" } });
    expect(plan.edits[0]!.path).toBe("/opt/omp/extensions/cwinmux-omp-session.ts");
  });

  it("resolves Copilot under COPILOT_HOME when set", () => {
    const plan = planInstall("copilot", { ...posixCtx, env: { COPILOT_HOME: "/opt/cop" } });
    expect(plan.edits[0]!.path).toBe("/opt/cop/config.json");
  });
});
