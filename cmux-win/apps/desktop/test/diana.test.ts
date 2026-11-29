import { describe, expect, it, vi } from "vitest";
import { validateProfile, profileEnvironment } from "../src/main/diana-profile";
import { parseAccountIdentity, parseCodexUsageWindows, readDianaUsage } from "../src/main/diana-usage";
import { agentCommand } from "../src/renderer/agent-launch";
import type { DianaProfile } from "../src/shared/diana";

vi.mock("../src/renderer/terminal-instance", () => ({ getInstance: vi.fn() }));
vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  execFileSync: vi.fn(() => { throw new Error("CLI unavailable in this fixture"); }),
}));

const profile: DianaProfile = { id: "codex-b", name: "Codex B", provider: "codex", configDir: "C:\\Accounts\\Codex B" };

describe("account launch boundary", () => {
  it("accepts only supported providers and absolute metadata directories", () => {
    expect(validateProfile(profile)).toEqual(profile);
    for (const value of [null, {}, { ...profile, provider: "__proto__" }, { ...profile, provider: "shell" }, { ...profile, configDir: "relative" }, { ...profile, configDir: "C:\\folder\ncommand" }]) {
      expect(() => validateProfile(value)).toThrow();
    }
  });

  it("sets only the selected profile variable without mutating parent environment", () => {
    const before = process.env.CODEX_HOME;
    expect(profileEnvironment(profile)).toEqual({ CODEX_HOME: profile.configDir });
    expect(profileEnvironment({ ...profile, provider: "claude" })).toEqual({ CLAUDE_CONFIG_DIR: profile.configDir });
    expect(profileEnvironment({ ...profile, provider: "hermes" })).toEqual({ HERMES_HOME: profile.configDir });
    expect(process.env.CODEX_HOME).toBe(before);
  });

  it("quotes PowerShell profile paths as literals", () => {
    expect(agentCommand({ ...profile, configDir: "C:\\Alice's & Bob\\profile" }, "powershell"))
      .toBe("$env:CODEX_HOME = 'C:\\Alice''s & Bob\\profile'; codex\r");
  });

  it("rejects line injection and unsafe cmd expansion", () => {
    expect(() => agentCommand({ ...profile, configDir: "C:\\folder\rwhoami" }, "pwsh")).toThrow();
    expect(() => agentCommand({ ...profile, configDir: "C:\\%UNSAFE%" }, "cmd")).toThrow();
    expect(() => agentCommand({ ...profile, configDir: 'C:\\a"&whoami' }, "cmd")).toThrow();
  });

  it("only generates allowlisted native resume commands after an explicit request", () => {
    const native = { ...profile, configDir: null };
    expect(agentCommand(native, "powershell")).toBe("codex\r");
    expect(agentCommand(native, "powershell", "abc-123")).toBe("codex resume abc-123\r");
    expect(agentCommand({ ...native, provider: "claude" }, "powershell", "abc-123")).toBe("claude --resume abc-123\r");
    for (const id of ["--dangerously-skip-permissions", "a;whoami", "a\rwhoami", "../file"]) {
      expect(() => agentCommand(native, "powershell", id)).toThrow();
    }
  });

  it("preserves native default discovery instead of forcing Claude into a different config layout", () => {
    const claude = { ...profile, provider: "claude" as const, configDir: null };
    expect(agentCommand(claude, "powershell", undefined, null))
      .toBe("Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue; claude\r");
    expect(agentCommand(claude, "powershell", undefined, "C:\\ExistingProfile"))
      .toBe("$env:CLAUDE_CONFIG_DIR = 'C:\\ExistingProfile'; claude\r");
  });
});

describe("usage display boundary", () => {
  it("uses actual window durations, clamps percentages and omits all unrelated fields", () => {
    expect(parseCodexUsageWindows({ rateLimits: {
      limitId: "codex", primary: { usedPercent: 125, windowDurationMins: 300, resetsAt: 123 },
      secondary: { usedPercent: 38, windowDurationMins: 10080, resetsAt: 456 },
      credits: { opaque: "must not leave the adapter" },
    } })).toEqual([
      { label: "5H", usedPercent: 100, resetsAt: 123 },
      { label: "7D", usedPercent: 38, resetsAt: 456 },
    ]);
  });

  it("does not turn missing or malformed limits into zero usage", () => {
    expect(parseCodexUsageWindows({})).toEqual([]);
    expect(parseCodexUsageWindows({ rateLimitsByLimitId: { codex: { primary: { usedPercent: "50", windowDurationMins: 10080 } } } }))
      .toEqual([{ label: "7D", usedPercent: null, resetsAt: null }]);
  });

  it("reports a missing Claude reader without invoking a model or inventing values", async () => {
    const result = await readDianaUsage({ ...profile, provider: "claude" });
    expect(result.status).toBe("error");
    expect(result.windows).toEqual([]);
    expect(result.message).toContain("/usage");
  });

  it("reports actual identity instead of inferring it from the profile alias", () => {
    expect(parseAccountIdentity({ account: { type: "chatgpt", email: "b@example.com", planType: "plus", accessToken: "private" } }, "codex"))
      .toEqual({ email: "b@example.com", plan: "plus" });
    expect(parseAccountIdentity({ loggedIn: true, email: "a@example.com", subscriptionType: "team", orgId: "private" }, "claude"))
      .toEqual({ email: "a@example.com", plan: "team" });
    for (const value of [null, {}, { account: null }, { account: { email: "A" } }, { account: { email: "a@example.com\nprivate" } }]) {
      expect(parseAccountIdentity(value, "codex")).toBeNull();
    }
    expect(parseAccountIdentity({ loggedIn: false, email: "stale@example.com" }, "claude")).toBeNull();
  });
});
