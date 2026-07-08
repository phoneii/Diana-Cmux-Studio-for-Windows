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
      expect(plan.edits[0]!.mutation.entries[0]!.command).toContain(winCtx.bridgePath);
    }
  });

  it("returns an empty plan (with a note) for a detection-only stub", () => {
    const plan = planInstall("gemini", posixCtx);
    expect(plan.edits).toHaveLength(0);
    expect(plan.note).toMatch(/detection-only/);
  });

  it("throws for an unknown agent", () => {
    expect(() => planInstall("does-not-exist", posixCtx)).toThrow(/Unknown agent/);
  });
});
