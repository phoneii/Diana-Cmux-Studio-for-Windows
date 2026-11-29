import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DianaProfile } from "../src/shared/diana";

const native = vi.hoisted(() => ({ execFileSync: vi.fn(), spawn: vi.fn(), existsSync: vi.fn(), mkdirSync: vi.fn() }));
vi.mock("node:child_process", () => ({ execFileSync: native.execFileSync, spawn: native.spawn }));
vi.mock("node:fs", () => ({ existsSync: native.existsSync, mkdirSync: native.mkdirSync }));

import { disposeDianaUsage, parseClaudeUsageWindows, readDianaUsage } from "../src/main/diana-usage";

type Request = { type: string; request_id: string; request: { subtype: string; skip_behaviors?: boolean } };
class FakeChild extends EventEmitter {
  requests: Request[] = [];
  stdout = new EventEmitter();
  stdin = Object.assign(new EventEmitter(), {
    write: vi.fn((line: string) => { this.requests.push(JSON.parse(line)); return true; }),
  });
  kill = vi.fn(() => { queueMicrotask(() => this.emit("close", 0)); return true; });

  reply(id: string, response: unknown, fragmented = false): void {
    const line = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: id, response } }) + "\n";
    if (fragmented) {
      const split = Math.floor(line.length / 2);
      this.stdout.emit("data", Buffer.from(line.slice(0, split)));
      this.stdout.emit("data", Buffer.from(line.slice(split)));
    } else this.stdout.emit("data", Buffer.from(line));
  }
}

const children: FakeChild[] = [];
const profile = (id: string, directory: string | null): DianaProfile => ({ id, name: id, provider: "claude", configDir: directory });
const company = profile("company", "C:\\Fixture Accounts\\company");
const personal = profile("personal", "C:\\Fixture Accounts\\personal");
const reset = "2026-11-27T02:00:00.500+00:00";
const quota = (five: unknown, week: unknown, subscription = "team") => ({
  subscription_type: subscription,
  rate_limits_available: true,
  rate_limits: { five_hour: { utilization: five, resets_at: reset }, seven_day: { utilization: week, resets_at: reset } },
  behaviors: null,
});

beforeEach(() => {
  children.length = 0;
  native.execFileSync.mockReset().mockReturnValue("C:\\Fixture CLI\\claude.exe\r\n");
  native.existsSync.mockReset().mockReturnValue(false);
  native.mkdirSync.mockReset();
  native.spawn.mockReset().mockImplementation(() => {
    const child = new FakeChild();
    children.push(child);
    return child;
  });
});
afterEach(() => { disposeDianaUsage(); vi.unstubAllEnvs(); });

describe("native Claude usage window boundary", () => {
  it("preserves real zero and percent values without multiplying fractions, and converts ISO reset times to seconds", () => {
    expect(parseClaudeUsageWindows(quota(0, 3))).toEqual([
      { label: "5H", usedPercent: 0, resetsAt: Date.parse(reset) / 1000 },
      { label: "7D", usedPercent: 3, resetsAt: Date.parse(reset) / 1000 },
    ]);
    expect(parseClaudeUsageWindows(quota(0.5, 100)).map(window => window.usedPercent)).toEqual([0.5, 100]);
  });

  it("keeps absent, unavailable, and malformed windows unknown", () => {
    for (const value of [{}, { ...quota(0, 0), rate_limits_available: false },
      { ...quota(0, 0), rate_limits: null },
      { ...quota(0, 0), rate_limits: { five_hour: null, seven_day: "invalid" } }]) {
      expect(parseClaudeUsageWindows(value)).toEqual([]);
    }
    for (const utilization of [null, undefined, "12", -1, 101, Infinity, NaN]) {
      expect(parseClaudeUsageWindows({ ...quota(0, 0), rate_limits: { five_hour: { utilization, resets_at: "invalid" } } }))
        .toEqual([{ label: "5H", usedPercent: null, resetsAt: null }]);
    }
  });

  it("reads only the two requested plan windows and ignores private/native extension fields", () => {
    expect(parseClaudeUsageWindows({ ...quota(12, 34), rate_limits: {
      ...quota(12, 34).rate_limits, seven_day_opus: { utilization: 99 }, private: "fixture-secret",
    }, credential: "fixture-secret" })).toEqual([
      { label: "5H", usedPercent: 12, resetsAt: Date.parse(reset) / 1000 },
      { label: "7D", usedPercent: 34, resetsAt: Date.parse(reset) / 1000 },
    ]);
  });
});

describe("Claude native control reader", () => {
  it("binds each profile identity and quota to its own child even when responses interleave", async () => {
    const companyRead = readDianaUsage(company);
    const personalRead = readDianaUsage(personal);
    expect(children).toHaveLength(2);
    const [a, b] = children as [FakeChild, FakeChild];
    a.reply("unrelated", { account: { email: "wrong@example.test" } });
    a.reply("usage-init", { account: { email: "company@example.test", subscriptionType: "Claude Team", apiProvider: "firstParty", accessToken: "fixture-secret" } }, true);
    b.reply("usage-init", { account: { email: "personal@example.test", subscriptionType: "Claude Pro" } });
    b.reply("usage-read", quota(3, 5, "pro"));
    a.reply("usage-read", { ...quota(0, 12), credential: "fixture-secret" });
    const [companyUsage, personalUsage] = await Promise.all([companyRead, personalRead]);
    expect(companyUsage.status).toBe("available");
    expect(companyUsage.account).toEqual({ email: "company@example.test", plan: "Claude Team" });
    expect(companyUsage.windows.map(window => window.usedPercent)).toEqual([0, 12]);
    expect(personalUsage.account).toEqual({ email: "personal@example.test", plan: "Claude Pro" });
    expect(personalUsage.windows.map(window => window.usedPercent)).toEqual([3, 5]);
    for (const child of children) {
      expect(child.requests).toEqual([
        { type: "control_request", request_id: "usage-init", request: { subtype: "initialize" } },
        { type: "control_request", request_id: "usage-read", request: { subtype: "get_usage", skip_behaviors: true } },
      ]);
      expect(child.kill).toHaveBeenCalledOnce();
    }
    expect(JSON.stringify([companyUsage, personalUsage])).not.toContain("fixture-secret");
    expect(native.spawn.mock.calls[0]?.[2].env.CLAUDE_CONFIG_DIR).toBe(company.configDir);
    expect(native.spawn.mock.calls[1]?.[2].env.CLAUDE_CONFIG_DIR).toBe(personal.configDir);
  });

  it("uses scoped private profiles, disables hooks/tools/MCP, and leaves the parent environment unchanged", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", "C:\\Fixture Parent");
    vi.stubEnv("CLAUDECODE", "parent-session");
    vi.stubEnv("CODEX_THREAD_ID", "parent-session");
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1");
    vi.stubEnv("CMUX_SOCKET_PATH", "fixture-pipe");
    vi.stubEnv("CWINMUX_WORKSPACE_ID", "fixture-workspace");
    const result = readDianaUsage(company);
    const [command, args, options] = native.spawn.mock.calls[0]!;
    expect(command).toBe("C:\\Fixture CLI\\claude.exe");
    expect(options.windowsHide).toBe(true);
    expect(options.env.CLAUDE_CONFIG_DIR).toBe(company.configDir);
    expect(options.env.DISABLE_AUTOUPDATER).toBe("1");
    for (const key of ["CLAUDECODE", "CODEX_THREAD_ID", "ELECTRON_RUN_AS_NODE", "CMUX_SOCKET_PATH", "CWINMUX_WORKSPACE_ID"]) {
      expect(options.env[key]).toBeUndefined();
    }
    expect(process.env.CLAUDE_CONFIG_DIR).toBe("C:\\Fixture Parent");
    expect(process.env.CLAUDECODE).toBe("parent-session");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toContain("--no-session-persistence");
    expect(JSON.parse(args[args.indexOf("--settings") + 1])).toEqual({ disableAllHooks: true });
    const child = children[0]!;
    child.reply("usage-init", { account: { email: "company@example.test", subscriptionType: "Claude Team" } });
    child.reply("usage-read", quota(0, 0));
    await result;
    expect(child.requests.every(request => request.type === "control_request")).toBe(true);
  });

  it("preserves native-default discovery when no profile environment override exists", async () => {
    vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
    const result = readDianaUsage(profile("native", null));
    expect(native.spawn.mock.calls[0]?.[2].env.CLAUDE_CONFIG_DIR).toBeUndefined();
    const child = children[0]!;
    child.reply("usage-init", { account: { email: "native@example.test", subscriptionType: "Claude Pro" } });
    child.reply("usage-read", quota(2, 4, "pro"));
    expect((await result).account?.email).toBe("native@example.test");
  });

  it("coalesces overlapping reads of the same profile without sharing other profile identities", async () => {
    const first = readDianaUsage(company);
    const second = readDianaUsage(company);
    expect(native.spawn).toHaveBeenCalledOnce();
    const child = children[0]!;
    child.reply("usage-init", { account: { email: "company@example.test", subscriptionType: "Claude Team" } });
    child.reply("usage-read", quota(0, 12));
    const results = await Promise.all([first, second]);
    expect(results[0]).toEqual(results[1]);
  });

  it("refuses numeric limits if the native process cannot establish its account identity", async () => {
    const result = readDianaUsage(company);
    const child = children[0]!;
    child.reply("usage-init", { account: { subscriptionType: "Claude Team" } });
    child.reply("usage-read", quota(7, 19));
    const usage = await result;
    expect(usage.status).not.toBe("available");
    expect(usage.account ?? null).toBeNull();
    expect(usage.windows).toEqual([]);
    expect(child.requests).toHaveLength(1);
  });

  it("falls back honestly when the native version does not support get_usage", async () => {
    const result = readDianaUsage(personal);
    const child = children[0]!;
    child.reply("usage-init", { account: { email: "personal@example.test", subscriptionType: "Claude Pro" } });
    child.stdout.emit("data", Buffer.from(JSON.stringify({ type: "control_response", response: {
      subtype: "error", request_id: "usage-read", error: "get_usage is not supported in this context",
    } }) + "\n"));
    const usage = await result;
    expect(usage.status).not.toBe("available");
    expect(usage.windows).toEqual([]);
    expect(usage.message).toContain("/usage");
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it("refuses numeric windows for unknown or missing native subscription types", async () => {
    for (const subscription of [undefined, null, "", "unknown", "api"]) {
      const result = readDianaUsage(company);
      const child = children.at(-1)!;
      child.reply("usage-init", { account: { email: "company@example.test", subscriptionType: "Claude Team", apiProvider: "firstParty" } });
      child.reply("usage-read", { ...quota(7, 19), subscription_type: subscription });
      const usage = await result;
      expect(usage.status).not.toBe("available");
      expect(usage.windows).toEqual([]);
    }
  });

  it("rejects an explicit non-firstParty backend even when it supplies a cached email", async () => {
    for (const apiProvider of ["bedrock", "vertex", "gateway"]) {
      const result = readDianaUsage(company);
      const child = children.at(-1)!;
      child.reply("usage-init", { account: { email: "cached@example.test", subscriptionType: "Claude Team", apiProvider } });
      child.reply("usage-read", quota(7, 19));
      const usage = await result;
      expect(usage.status).not.toBe("available");
      expect(usage.windows).toEqual([]);
    }
  });
});

describe("Claude usage under the endpoint's rate limit (429 → rate_limits: null)", () => {
  const throttled = { subscription_type: "pro", rate_limits_available: true, rate_limits: null, behaviors: null };
  const later = "2026-11-28T02:00:00.000+00:00";
  const good = { ...quota(3, 5, "pro"), rate_limits: { five_hour: { utilization: 3, resets_at: later }, seven_day: { utilization: 5, resets_at: later } } };
  const read = async (answer: unknown) => {
    const result = readDianaUsage(personal);
    const child = children.at(-1)!;
    child.reply("usage-init", { account: { email: "personal@example.test", subscriptionType: "Claude Pro" } });
    child.reply("usage-read", answer);
    return result;
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-27T12:00:00Z")); });
  afterEach(() => vi.useRealTimers());

  it("keeps the last good bars when Claude refuses a later read", async () => {
    expect((await read(good)).windows.map((w) => w.usedPercent)).toEqual([3, 5]);
    vi.setSystemTime(new Date("2026-11-27T12:06:00Z"));
    const usage = await read(throttled);
    expect(usage.status).toBe("available");
    expect(usage.windows.map((w) => w.usedPercent)).toEqual([3, 5]);
    expect(usage.message).toContain("ค่าล่าสุดเมื่อ");
  });

  it("asks Claude at most once per 5 minutes per account", async () => {
    await read(good);
    vi.setSystemTime(new Date("2026-11-27T12:01:00Z"));
    expect((await readDianaUsage(personal)).windows.map((w) => w.usedPercent)).toEqual([3, 5]);
    expect(native.spawn).toHaveBeenCalledOnce();
    vi.setSystemTime(new Date("2026-11-27T12:05:01Z"));
    void readDianaUsage(personal);
    expect(native.spawn).toHaveBeenCalledTimes(2);
  });

  it("says Claude is throttling (not 'no limits for this plan') and waits before asking again", async () => {
    const usage = await read(throttled);
    expect(usage.status).not.toBe("available");
    expect(usage.message).toContain("ถามถี่เกิน");
    await readDianaUsage(personal);
    expect(native.spawn).toHaveBeenCalledOnce();
  });

  it("drops a remembered percentage once its reset time has passed", async () => {
    await read(good);
    vi.setSystemTime(new Date("2026-11-28T02:00:01Z"));
    const usage = await read(throttled);
    expect(usage.windows.map((w) => w.usedPercent)).toEqual([null, null]);
  });
});
