import { describe, expect, it, vi } from "vitest";
import type { DianaProfile, DianaUsage } from "../src/shared/diana";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
const { chooseAccount, codexAccount, pickClaudeAccount, delegateLaunchLine, delegatePrompt, findAccount, trustAnswer } = await import("../src/main/agents/delegate");

const A: DianaProfile = { id: "claude-default", name: "Claude A", provider: "claude", configDir: "C:\\Users\\me\\.claude-accounts\\claude-b" };
const B: DianaProfile = { id: "claude-b", name: "Claude B", provider: "claude", configDir: "C:\\Users\\me\\.claude-accounts\\claude-personal" };
const usage = (five: number | null, week: number | null, weekReset: string, fiveReset = "2026-11-28T05:00:00Z"): DianaUsage => ({
  profileId: "x", status: "available", source: "t", message: "", checkedAt: 0, account: null,
  windows: [
    { label: "5H", usedPercent: five, resetsAt: Date.parse(fiveReset) / 1000 },
    { label: "7D", usedPercent: week, resetsAt: Date.parse(weekReset) / 1000 },
  ],
});

describe("which account takes new work", () => {
  it("uses the account whose week resets first while it has room (owner: Claude B resets first → use it up)", () => {
    const pick = chooseAccount([
      { profile: A, usage: usage(10, 45, "2026-12-01T16:00:00Z") },
      { profile: B, usage: usage(30, 70, "2026-11-29T02:00:00Z") },
    ]);
    expect(pick?.profile.name).toBe("Claude B");
    expect(pick?.reason).toContain("resets first");
  });

  it("skips an account that is at its 5-hour or weekly limit", () => {
    expect(chooseAccount([
      { profile: A, usage: usage(10, 45, "2026-12-01T16:00:00Z") },
      { profile: B, usage: usage(95, 70, "2026-11-29T02:00:00Z") },
    ])?.profile.name).toBe("Claude A");
    expect(chooseAccount([
      { profile: A, usage: usage(10, 45, "2026-12-01T16:00:00Z") },
      { profile: B, usage: usage(5, 99, "2026-11-29T02:00:00Z") },
    ])?.profile.name).toBe("Claude A");
  });

  it("prefers known room over unknown usage, and when all are full picks the one that frees up first", () => {
    expect(chooseAccount([
      { profile: B, usage: null },
      { profile: A, usage: usage(10, 45, "2026-12-01T16:00:00Z") },
    ])?.profile.name).toBe("Claude A");
    expect(chooseAccount([
      { profile: A, usage: usage(99, 45, "2026-12-01T16:00:00Z", "2026-11-28T09:00:00Z") },
      { profile: B, usage: usage(97, 70, "2026-11-29T02:00:00Z", "2026-11-28T06:00:00Z") },
    ])?.profile.name).toBe("Claude B");
    expect(chooseAccount([])).toBeNull();
  });

  it("finds an account by id or display name", () => {
    expect(findAccount([A, B], "claude b")?.id).toBe("claude-b");
    expect(findAccount([A, B], "claude-default")?.name).toBe("Claude A");
    expect(findAccount([A, B], "nobody")).toBeNull();
  });
});

describe("auto account for the pane launcher (owner 2026-12-09)", () => {
  it("reads each account's limits; one that fails to read goes after the known ones", async () => {
    const read = vi.fn(async (p: DianaProfile) => {
      if (p.id === A.id) throw new Error("not logged in");
      return usage(10, 20, "2026-12-01T16:00:00Z");
    });
    const pick = await pickClaudeAccount([A, B], read);
    expect(read).toHaveBeenCalledTimes(2);
    expect(pick?.profile.id).toBe(B.id);
  });

  it("gives nothing when there is no Claude account", async () => {
    expect(await pickClaudeAccount([], vi.fn())).toBeNull();
  });
});

describe("starting the delegated Claude", () => {
  it("quotes the account, folder and prompt for PowerShell", () => {
    const line = delegateLaunchLine(B, "D:\\work\\Planning", "Read it's brief");
    expect(line).toBe("$env:CLAUDE_CONFIG_DIR = 'C:\\Users\\me\\.claude-accounts\\claude-personal'; Set-Location -LiteralPath 'D:\\work\\Planning'; claude 'Read it''s brief'\r");
    expect(() => delegateLaunchLine(B, "D:\\x", "evil\r\nRemove-Item")).toThrow();
    expect(delegatePrompt("D:\\runs\\BRIEF.md", null, "surface:32")).toContain("D:/runs/BRIEF.md");
  });

  it("answers Claude's folder-trust prompt with its Yes option, whatever its position", () => {
    const yesFirst = "\x1b[1mDo you trust the files in this folder?\x1b[0m\r\n❯\x1b[1C1.\x1b[1CYes,\x1b[1Cproceed\r\n  2. No, exit";
    const noFirst = "Is this a project you trust?\r\n❯ 1. No, exit\r\n  2. Yes, I trust this folder";
    expect(trustAnswer(yesFirst)).toEqual(["1", "\r"]);
    expect(trustAnswer(noFirst)).toEqual(["2", "\r"]);
    expect(trustAnswer("✻ Thinking… 1. Yes")).toBeNull();
  });

  it("answers the unnumbered home-folder prompt (No, exit first and selected) with Down + Enter", () => {
    // Shape from surface:41's screen on 2026-11-28 (spaces drawn as cursor moves).
    const home = "Quick\x1b[1Csafety\x1b[1Ccheck:\x1b[1CIs\x1b[1Cthis\x1b[1Ca\x1b[1Cproject\x1b[1Cyou\x1b[1Ccreated\x1b[1Cor\x1b[1Cone\x1b[1Cyou\x1b[1Ctrust?\r\n" +
      "\x1b[36m❯\x1b[1CNo,\x1b[1Cexit\x1b[0m\r\n  Yes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\r\nEnter\x1b[1Cto\x1b[1Cconfirm\x1b[1C·\x1b[1CEsc\x1b[1Cto\x1b[1Ccancel";
    expect(trustAnswer(home)).toEqual(["\x1b[B", "\r"]);
    expect(trustAnswer("Is this a project you trust?\r\n❯ Yes, I trust this folder\r\n  No, exit\r\nEnter to confirm")).toEqual(["\r"]);
    expect(trustAnswer("Is this a project you trust?")).toBeNull(); // options not drawn yet
  });
});

describe("starting a delegated Codex (owner 2026-12-04)", () => {
  const X: DianaProfile = { id: "codex-work", name: "Codex Work", provider: "codex", configDir: "C:\\Users\\me\\.codex-work" };
  const Y: DianaProfile = { id: "codex-home", name: "Codex Home", provider: "codex", configDir: "C:\\Users\\me\\.codex" };
  const resume = "0123abcd-0123-4567-89ab-0123456789ab";

  it("starts codex with CODEX_HOME and never adds --resume; the Claude line is unchanged", () => {
    expect(delegateLaunchLine(X, "D:\\work", "Read it's brief", resume))
      .toBe("$env:CODEX_HOME = 'C:\\Users\\me\\.codex-work'; Set-Location -LiteralPath 'D:\\work'; codex 'Read it''s brief'\r");
    expect(delegateLaunchLine({ ...X, configDir: null }, "D:\\work", "go"))
      .toBe("Remove-Item Env:CODEX_HOME -ErrorAction SilentlyContinue; Set-Location -LiteralPath 'D:\\work'; codex 'go'\r");
    expect(delegateLaunchLine(B, "D:\\work", "go", resume))
      .toBe(`$env:CLAUDE_CONFIG_DIR = 'C:\\Users\\me\\.claude-accounts\\claude-personal'; Set-Location -LiteralPath 'D:\\work'; claude --resume ${resume} 'go'\r`);
  });

  it("resumes a Claude chat with no prompt when none is given (manual account switch)", () => {
    expect(delegateLaunchLine(B, "D:\\work", "", resume))
      .toBe(`$env:CLAUDE_CONFIG_DIR = 'C:\\Users\\me\\.claude-accounts\\claude-personal'; Set-Location -LiteralPath 'D:\\work'; claude --resume ${resume}\r`);
  });

  it("picks the named Codex account, else the first one, else Codex's own login", () => {
    expect(codexAccount([X, Y], "codex home")?.id).toBe("codex-home");
    expect(codexAccount([X, Y], "nobody")).toBeNull();
    expect(codexAccount([X, Y], "Auto")?.id).toBe("codex-work");
    expect(codexAccount([], "auto")).toEqual({ id: "codex", name: "Codex", provider: "codex", configDir: null });
  });
});
