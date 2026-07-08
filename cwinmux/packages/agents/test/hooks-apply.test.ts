import { describe, it, expect } from "vitest";
import { planInstall } from "../src/hooks/planner.js";
import { applyInstall, applyRemove } from "../src/hooks/apply.js";
import type { HookFs, InstallContext } from "../src/hooks/types.js";

/** In-memory HookFs so apply logic is tested without touching disk. */
function makeFs(seed: Record<string, string> = {}): HookFs & { dump(): Record<string, string> } {
  const files = new Map<string, string>(Object.entries(seed));
  const dirs = new Set<string>();
  return {
    existsSync: (p) => files.has(p) || dirs.has(p),
    readFileSync: (p) => {
      const v = files.get(p);
      if (v === undefined) throw new Error("ENOENT " + p);
      return v;
    },
    writeFileSync: (p, d) => {
      files.set(p, d);
    },
    renameSync: (from, to) => {
      const v = files.get(from);
      if (v === undefined) throw new Error("ENOENT " + from);
      files.set(to, v);
      files.delete(from);
    },
    mkdirSync: (p) => {
      dirs.add(p);
    },
    rmSync: (p) => {
      files.delete(p);
    },
    dump: () => Object.fromEntries(files),
  };
}

const ctx: InstallContext = {
  platform: "posix",
  home: "/home/a",
  bridgePath: "/home/a/.cwinmux/hooks/cwinmux-bridge.mjs",
};

describe("Claude json-hooks apply", () => {
  const plan = planInstall("claude", ctx);
  const settingsPath = "/home/a/.claude/settings.json";

  it("installs into a fresh (absent) settings.json", () => {
    const fs = makeFs();
    const out = applyInstall(plan, fs);
    expect(out.ok).toBe(true);
    expect(out.results[0]!.status).toBe("installed");
    const parsed = JSON.parse(fs.dump()[settingsPath]!);
    expect(Object.keys(parsed.hooks).sort()).toEqual(
      ["Notification", "PostToolUse", "PreToolUse", "SessionStart", "Stop", "SubagentStop"].sort(),
    );
    expect(parsed.hooks.PreToolUse[0].matcher).toBe("AskUserQuestion");
    expect(parsed.hooks.Stop[0].hooks[0].command).toContain("cwinmux-bridge.mjs");
  });

  it("is idempotent — re-install reports unchanged and does not duplicate groups", () => {
    const fs = makeFs();
    applyInstall(plan, fs);
    const first = JSON.parse(fs.dump()[settingsPath]!);
    const out2 = applyInstall(plan, fs);
    expect(out2.results[0]!.status).toBe("unchanged");
    const second = JSON.parse(fs.dump()[settingsPath]!);
    expect(second).toEqual(first);
    expect(second.hooks.Stop).toHaveLength(1);
  });

  it("preserves foreign hooks and other settings keys", () => {
    const fs = makeFs({
      [settingsPath]: JSON.stringify({
        model: "opus",
        permissions: { allow: ["Bash"] },
        hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "my-own-hook" }] }] },
      }),
    });
    applyInstall(plan, fs);
    const parsed = JSON.parse(fs.dump()[settingsPath]!);
    expect(parsed.model).toBe("opus");
    expect(parsed.permissions.allow).toEqual(["Bash"]);
    // Foreign Stop hook kept; cmux-win Stop hook appended.
    const cmds = parsed.hooks.Stop.flatMap((g: { hooks: { command: string }[] }) => g.hooks.map((h) => h.command));
    expect(cmds).toContain("my-own-hook");
    expect(cmds.some((c: string) => c.includes("cwinmux-bridge.mjs"))).toBe(true);
  });

  it("remove strips only cwinmux groups, leaving foreign hooks", () => {
    const fs = makeFs({
      [settingsPath]: JSON.stringify({
        hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "my-own-hook" }] }] },
      }),
    });
    applyInstall(plan, fs);
    const out = applyRemove(plan, fs);
    expect(out.results[0]!.status).toBe("removed");
    const parsed = JSON.parse(fs.dump()[settingsPath]!);
    const cmds = parsed.hooks.Stop.flatMap((g: { hooks: { command: string }[] }) => g.hooks.map((h) => h.command));
    expect(cmds).toEqual(["my-own-hook"]);
    // No cmux-win events remain.
    expect(parsed.hooks.PreToolUse).toBeUndefined();
  });

  it("remove on an absent file is a no-op", () => {
    const fs = makeFs();
    const out = applyRemove(plan, fs);
    expect(out.results[0]!.status).toBe("absent");
  });

  it("refuses to overwrite a corrupted settings.json", () => {
    const fs = makeFs({ [settingsPath]: "{ this is not json" });
    const out = applyInstall(plan, fs);
    expect(out.ok).toBe(false);
    expect(out.results[0]!.status).toBe("error");
    // File left untouched.
    expect(fs.dump()[settingsPath]).toBe("{ this is not json");
  });

  it("is prototype-pollution safe when loading settings", () => {
    const fs = makeFs({ [settingsPath]: '{"__proto__":{"polluted":true},"hooks":{}}' });
    applyInstall(plan, fs);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("Codex config.toml flag apply", () => {
  const plan = planInstall("codex", ctx);
  const tomlPath = "/home/a/.codex/config.toml";

  it("adds the marked flag on install; idempotent; removes on uninstall", () => {
    const fs = makeFs({ [tomlPath]: 'model = "gpt-5"\n' });
    applyInstall(plan, fs);
    const after = fs.dump()[tomlPath]!;
    expect(after).toContain('model = "gpt-5"');
    expect(after).toContain("# cwinmux-agent-hook");
    expect(after).toContain("hooks = true");

    const out2 = applyInstall(plan, fs);
    const tomlResult2 = out2.results.find((r) => r.role === "toml-flag")!;
    expect(tomlResult2.status).toBe("unchanged");

    applyRemove(plan, fs);
    const removed = fs.dump()[tomlPath]!;
    expect(removed).not.toContain("# cwinmux-agent-hook");
    expect(removed).not.toContain("hooks = true");
    expect(removed).toContain('model = "gpt-5"');
  });

  it("treats a pre-existing user `hooks = true` as satisfied", () => {
    const fs = makeFs({ [tomlPath]: "hooks = true\n" });
    const out = applyInstall(plan, fs);
    const tomlResult = out.results.find((r) => r.role === "toml-flag")!;
    expect(tomlResult.status).toBe("unchanged");
  });
});

describe("Cursor flat json-hooks apply", () => {
  const plan = planInstall("cursor", ctx);
  const hooksPath = "/home/a/.cursor/hooks.json";

  it("installs flat hooks + version, is idempotent, and removes surgically", () => {
    const fs = makeFs();
    const out = applyInstall(plan, fs);
    expect(out.results[0]!.status).toBe("installed");
    const parsed = JSON.parse(fs.dump()[hooksPath]!);
    expect(parsed.version).toBe(1);
    // Flat: event → [{ command }] (no nested hooks[] / matcher wrapper).
    expect(parsed.hooks.stop[0].command).toContain("cwinmux-bridge.mjs");
    expect(parsed.hooks.stop[0].hooks).toBeUndefined();

    const out2 = applyInstall(plan, fs);
    expect(out2.results[0]!.status).toBe("unchanged");

    const rem = applyRemove(plan, fs);
    expect(rem.results[0]!.status).toBe("removed");
    const after = JSON.parse(fs.dump()[hooksPath]!);
    expect(after.hooks?.stop).toBeUndefined();
  });

  it("preserves a foreign flat hook on the same event", () => {
    const fs = makeFs({
      [hooksPath]: JSON.stringify({ version: 1, hooks: { stop: [{ command: "their-hook" }] } }),
    });
    applyInstall(plan, fs);
    const parsed = JSON.parse(fs.dump()[hooksPath]!);
    const cmds = parsed.hooks.stop.map((h: { command: string }) => h.command);
    expect(cmds).toContain("their-hook");
    expect(cmds.some((c: string) => c.includes("cwinmux-bridge"))).toBe(true);
    applyRemove(plan, fs);
    const after = JSON.parse(fs.dump()[hooksPath]!);
    expect(after.hooks.stop.map((h: { command: string }) => h.command)).toEqual(["their-hook"]);
  });
});

describe("Kimi TOML block + Rovo YAML block apply", () => {
  it("appends a marker-fenced TOML [[hooks]] block, idempotent, surgical remove", () => {
    const plan = planInstall("kimi", ctx);
    const p = "/home/a/.kimi-code/config.toml";
    const fs = makeFs({ [p]: 'model = "kimi-k2"\n' });
    const out = applyInstall(plan, fs);
    expect(out.results[0]!.status).toBe("updated");
    const after = fs.dump()[p]!;
    expect(after).toContain('model = "kimi-k2"');
    expect(after).toContain("# cwinmux-agent-hook kimi begin");
    expect(after).toContain("[[hooks]]");
    expect(after).toContain("# cwinmux-agent-hook kimi end");

    expect(applyInstall(plan, fs).results[0]!.status).toBe("unchanged");

    applyRemove(plan, fs);
    const removed = fs.dump()[p]!;
    expect(removed).toContain('model = "kimi-k2"');
    expect(removed).not.toContain("[[hooks]]");
    expect(removed).not.toContain("cwinmux-agent-hook");
  });

  it("writes a YAML hooks block for Rovo Dev into a fresh config.yml", () => {
    const plan = planInstall("rovodev", ctx);
    const p = "/home/a/.rovodev/config.yml";
    const fs = makeFs();
    const out = applyInstall(plan, fs);
    expect(out.results[0]!.status).toBe("installed");
    const after = fs.dump()[p]!;
    expect(after).toContain("hooks:");
    expect(after).toContain("on_complete:");
    applyRemove(plan, fs);
    expect(fs.dump()[p]).toBe("");
  });
});

describe("OpenCode two-plugin apply", () => {
  const plan = planInstall("opencode", ctx);
  it("writes both session + feed plugins and removes both", () => {
    const fs = makeFs();
    const out = applyInstall(plan, fs);
    expect(out.ok).toBe(true);
    expect(out.results).toHaveLength(2);
    const dump = fs.dump();
    expect(dump["/home/a/.config/opencode/plugins/cwinmux-session.js"]).toContain("cwinmux-agent-hook");
    expect(dump["/home/a/.config/opencode/plugins/cwinmux-feed.js"]).toContain("cwinmux-agent-hook");
    const rem = applyRemove(plan, fs);
    expect(rem.results.every((r) => r.status === "removed")).toBe(true);
  });
});

describe("Pi extension write-file apply", () => {
  const plan = planInstall("pi", ctx);
  const extPath = "/home/a/.pi/agent/extensions/cmux-session.ts";

  it("writes the extension, is idempotent, and removes it", () => {
    const fs = makeFs();
    const out = applyInstall(plan, fs);
    expect(out.results[0]!.status).toBe("installed");
    expect(fs.dump()[extPath]).toContain("cwinmux-agent-hook");

    const out2 = applyInstall(plan, fs);
    expect(out2.results[0]!.status).toBe("unchanged");

    const rem = applyRemove(plan, fs);
    expect(rem.results[0]!.status).toBe("removed");
    expect(fs.dump()[extPath]).toBeUndefined();
  });

  it("does not delete a foreign file at the extension path on remove", () => {
    const fs = makeFs({ [extPath]: "// someone else's extension\n" });
    const rem = applyRemove(plan, fs);
    expect(rem.results[0]!.status).toBe("absent");
    expect(fs.dump()[extPath]).toBe("// someone else's extension\n");
  });
});
