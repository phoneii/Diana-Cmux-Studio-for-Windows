import { describe, it, expect } from "vitest";
import {
  AGENT_CATALOG,
  FIRST_CLASS_AGENT_IDS,
  agentById,
  hookCapableAgents,
  resolveFilePath,
  resolveHookFiles,
  resolveSessionIndexPaths,
  type PlatformCtx,
} from "../src/catalog.js";

describe("catalog completeness invariants", () => {
  it("every hookCapable agent has a hookConfig with ≥1 event and ≥1 file on BOTH platforms", () => {
    for (const entry of hookCapableAgents()) {
      expect(entry.hookConfig, entry.id).toBeDefined();
      expect(entry.hookConfig!.events.length, `${entry.id} events`).toBeGreaterThan(0);
      expect(entry.hookConfig!.files.length, `${entry.id} files`).toBeGreaterThan(0);
      for (const platform of ["win", "posix"] as const) {
        const home = platform === "win" ? "C:\\Users\\a" : "/home/a";
        const files = resolveHookFiles(entry, { platform, home });
        expect(files.length, `${entry.id}/${platform}`).toBeGreaterThan(0);
        for (const f of files) {
          expect(f.path.length, `${entry.id}/${platform}/${f.role}`).toBeGreaterThan(home.length);
        }
      }
    }
  });

  it("every hookConfig event has a payloadKind and disable env var + session store suffix", () => {
    for (const entry of hookCapableAgents()) {
      expect(entry.hookConfig!.disableEnvVar).toMatch(/^CMUX_.*_HOOKS_DISABLED$/);
      expect(entry.hookConfig!.sessionStoreSuffix.length).toBeGreaterThan(0);
      for (const ev of entry.hookConfig!.events) {
        expect(ev.name.length, `${entry.id} event name`).toBeGreaterThan(0);
        expect(ev.payloadKind, `${entry.id}/${ev.name}`).toBeTruthy();
      }
    }
  });

  it("every agent has executables for both worlds and a resume builder", () => {
    for (const entry of AGENT_CATALOG) {
      expect(entry.executables.posix.length, entry.id).toBeGreaterThan(0);
      expect(entry.executables.win.length, entry.id).toBeGreaterThan(0);
      const argv = entry.resumeCommand("SID");
      expect(argv.length).toBeGreaterThanOrEqual(2);
      expect(argv).toContain("SID");
    }
  });

  it("the M5 first-class agents are all present and hookCapable", () => {
    for (const id of FIRST_CLASS_AGENT_IDS) {
      const e = agentById(id);
      expect(e, id).toBeDefined();
      expect(e!.hookCapable, id).toBe(true);
    }
  });

  it("session-index kinds are consistent: claude→claude-jsonl, codex→codex-sqlite, pi→none", () => {
    expect(agentById("claude")!.sessionIndex.kind).toBe("claude-jsonl");
    expect(agentById("codex")!.sessionIndex.kind).toBe("codex-sqlite");
    expect(agentById("pi")!.sessionIndex.kind).toBe("none");
    // Non-`none` index kinds must supply at least one path.
    for (const e of AGENT_CATALOG) {
      if (e.sessionIndex.kind !== "none") {
        expect(e.sessionIndex.paths.length, e.id).toBeGreaterThan(0);
      }
    }
  });

  it("aliases resolve (rovo→rovodev, hermes→hermes-agent)", () => {
    expect(agentById("rovo")!.id).toBe("rovodev");
    expect(agentById("hermes")!.id).toBe("hermes-agent");
    expect(agentById("CLAUDE")!.id).toBe("claude");
    expect(agentById("nope")).toBeUndefined();
  });

  it("the wider catalog covers the M8 fill list", () => {
    const ids = new Set(AGENT_CATALOG.map((e) => e.id));
    for (const id of ["gemini", "cursor", "amp", "opencode", "copilot", "aider", "kimi", "rovodev", "hermes-agent"]) {
      expect(ids.has(id), id).toBe(true);
    }
  });
});

describe("path resolution matrix (win / posix / wsl)", () => {
  it("resolves Claude settings.json per platform", () => {
    const claude = agentById("claude")!;
    const settings = claude.hookConfig!.files[0]!;
    expect(resolveFilePath(settings, { platform: "win", home: "C:\\Users\\a" })).toBe(
      "C:\\Users\\a\\.claude\\settings.json",
    );
    // POSIX form doubles as the in-WSL path.
    expect(resolveFilePath(settings, { platform: "posix", home: "/home/a" })).toBe("/home/a/.claude/settings.json");
  });

  it("honors CODEX_HOME override for Codex, keeping the file name + subpath", () => {
    const codex = agentById("codex")!;
    const hooks = codex.hookConfig!.files.find((f) => f.role === "hooks")!;
    const ctx: PlatformCtx = { platform: "posix", home: "/home/a", env: { CODEX_HOME: "/opt/codex" } };
    expect(resolveFilePath(hooks, ctx)).toBe("/opt/codex/hooks.json");
    // Session sessions dir carries a subpath under the override.
    const sessions = codex.sessionIndex.paths.find((p) => p.role === "sessions")!;
    expect(resolveFilePath(sessions, ctx)).toBe("/opt/codex/sessions");
  });

  it("resolves the Claude projects index dir on both platforms", () => {
    const claude = agentById("claude")!;
    expect(resolveSessionIndexPaths(claude, { platform: "win", home: "C:\\Users\\a" })).toEqual([
      "C:\\Users\\a\\.claude\\projects",
    ]);
    expect(resolveSessionIndexPaths(claude, { platform: "posix", home: "/home/a" })).toEqual([
      "/home/a/.claude/projects",
    ]);
  });

  it("resolves the Pi extension path, honoring PI_CODING_AGENT_DIR", () => {
    const pi = agentById("pi")!;
    const ext = pi.hookConfig!.files[0]!;
    expect(resolveFilePath(ext, { platform: "posix", home: "/home/a" })).toBe(
      "/home/a/.pi/agent/extensions/cmux-session.ts",
    );
    expect(
      resolveFilePath(ext, { platform: "posix", home: "/home/a", env: { PI_CODING_AGENT_DIR: "/x/agent" } }),
    ).toBe("/x/agent/extensions/cmux-session.ts");
  });
});
