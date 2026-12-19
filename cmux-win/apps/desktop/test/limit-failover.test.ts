import { mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DianaProfile, DianaUsage } from "../src/shared/diana";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
const { chooseAccount, delegateLaunchLine } = await import("../src/main/agents/delegate");
const { CONTINUE_PROMPT, MANUAL_CONTINUE_PROMPT, LimitFailover, copyChat, readLimitHit } = await import("../src/main/agents/limit-failover");

const SID = "fa4b695b-8917-40cc-a394-d6972be5bdd2";
const NOW = Date.parse("2026-12-03T05:00:00Z");
const RESET = NOW / 1000 + 3600;
const PROJECT = "D--work-app";

/** The entry Claude writes when an account runs out (shape seen 2026-11-29). */
const limitEntry = (uuid: string, resetsAt: number, kind = "five_hour") => JSON.stringify({
  type: "assistant", uuid, timestamp: "2026-12-03T05:00:00Z",
  message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "You've hit your 5-hour limit · resets 1pm (Asia/Bangkok)" }] },
  apiError: "usage_limit_reached",
  quotaLimits: { status: "rejected", resetsAt, rateLimitType: kind },
});
const userEntry = JSON.stringify({ type: "user", uuid: "u-2", message: { role: "user", content: "hello" } });
const reply = JSON.stringify({ type: "assistant", uuid: "a-1", message: { role: "assistant", content: [{ type: "text", text: "You've hit your 5-hour limit · resets 1pm (quoted in a normal reply)" }] } });
const meta = JSON.stringify({ type: "last-prompt", lastPrompt: "x" });

const usage = (five: number, week: number, fiveReset = RESET, weekReset = RESET + 86_400): DianaUsage => ({
  profileId: "x", status: "available", source: "t", message: "", checkedAt: 0, account: null,
  windows: [{ label: "5H", usedPercent: five, resetsAt: fiveReset }, { label: "7D", usedPercent: week, resetsAt: weekReset }],
});

describe("seeing that a pane's account ran out (2026-12-03)", () => {
  it("finds Claude's limit entry at the end of the chat, with its reset time", () => {
    const tail = `{"partial line from the middle\n${reply}\n${limitEntry("hit-1", RESET)}\n${meta}\n`;
    expect(readLimitHit(tail, NOW / 1000)).toEqual({ uuid: "hit-1", resetsAt: RESET, kind: "five_hour" });
  });

  it("ignores an old hit, a hit the chat already moved past, and a reply that only quotes the message", () => {
    expect(readLimitHit(`${limitEntry("old", NOW / 1000 - 60)}\n`, NOW / 1000)).toBeNull();
    expect(readLimitHit(`${limitEntry("hit-1", RESET)}\n${userEntry}\n`, NOW / 1000)).toBeNull();
    expect(readLimitHit(`${reply}\n${meta}\n`, NOW / 1000)).toBeNull();
  });
});

describe("account margin for new work and moves", () => {
  const A: DianaProfile = { id: "a", name: "Claude A", provider: "claude", configDir: "X:\\acc\\a" };
  const B: DianaProfile = { id: "b", name: "Claude B", provider: "claude", configDir: "X:\\acc\\b" };

  it("treats 90% of the 5-hour window or 95% of the week as nearly out", () => {
    expect(chooseAccount([{ profile: A, usage: usage(10, 96) }, { profile: B, usage: usage(20, 50, RESET, RESET + 999_999) }])?.profile.name).toBe("Claude B");
    const out = chooseAccount([{ profile: A, usage: usage(10, 96) }]);
    expect(out?.full).toBe(true);
    expect(out?.freeAt).toBe(RESET + 86_400); // full in the week window: frees up when the week resets
    expect(chooseAccount([{ profile: A, usage: usage(89, 94) }])?.full).toBe(false);
    expect(chooseAccount([{ profile: A, usage: usage(90, 10) }])?.full).toBe(true);
  });
});

describe("moving the chat to an account with room", () => {
  let home: string;
  const dirA = () => join(home, "acc-a");
  const dirB = () => join(home, "acc-b");
  const profiles = (): DianaProfile[] => [
    { id: "a", name: "Claude A", provider: "claude", configDir: dirA() },
    { id: "b", name: "Claude B", provider: "claude", configDir: dirB() },
  ];

  function setup(usageOf: (p: DianaProfile) => DianaUsage | null) {
    home = mkdtempSync(join(tmpdir(), "failover-"));
    const project = join(dirA(), "projects", PROJECT);
    mkdirSync(join(project, SID, "subagents"), { recursive: true });
    writeFileSync(join(project, `${SID}.jsonl`), `${userEntry}\n${limitEntry("hit-1", RESET)}\n`);
    writeFileSync(join(project, SID, "subagents", "agent-1.jsonl"), "{}\n");
    let alive = true;
    const state = { configDir: dirA(), pid: 4242, menu: "none" as "none" | "copied" | "no-copy" | "stuck", pending: false };
    const writes: string[] = [];
    const notes: Array<string | null> = [];
    const presented: string[] = [];
    const failover = new LimitFailover({
      home,
      enabled: () => true,
      surfaces: () => ["surface:7"],
      chatOf: () => ({ sessionId: SID, cwd: "D:\\work\\app", configDir: state.configDir, pid: state.pid }),
      statusOf: () => "idle",
      shellOf: () => "powershell",
      write: (_id, data) => { writes.push(data); if (data === "\x03" && writes.filter((w) => w === "\x03").length === 3) alive = false; },
      setNote: (_id, note) => notes.push(note),
      profiles,
      usage: async (p) => usageOf(p),
      present: (_id, p) => presented.push(p.name),
      answerTrust: () => {},
      answerAccount: async () => state.menu,
      pendingInput: () => state.pending,
      alive: () => alive,
      logPath: join(home, "limit-failover.log"),
      handledPath: join(home, "handled.json"),
      sleep: async () => {},
      now: () => NOW,
    });
    return { failover, writes, notes, presented, state, revive: () => { alive = true; } };
  }

  afterEach(() => vi.useRealTimers());

  it("copies the chat to the other account and resumes it there, in the same pane, only after Claude exited", async () => {
    const { failover, writes, notes, presented } = setup((p) => (p.id === "b" ? usage(20, 40) : usage(100, 50)));
    await failover.check();

    expect(existsSync(join(dirB(), "projects", PROJECT, `${SID}.jsonl`))).toBe(true);
    expect(existsSync(join(dirB(), "projects", PROJECT, SID, "subagents", "agent-1.jsonl"))).toBe(true);
    expect(writes.slice(0, 3)).toEqual(["\x03", "\x03", "\x03"]);
    expect(writes[3]).toBe(delegateLaunchLine(profiles()[1]!, "D:\\work\\app", CONTINUE_PROMPT, SID));
    expect(writes[3]).toContain(`claude --resume ${SID} 'continue the task you were doing; the previous account ran out of limit'`);
    expect(presented).toEqual(["Claude B"]);
    expect(notes.at(-1)).toBe("ย้ายไป Claude B · limit Claude A หมด");
    expect(readFileSync(join(home, "limit-failover.log"), "utf8")).toMatch(/surface:7\tClaude A\tClaude B\t/);

    // The copied chat ends with the same hit: it is never acted on twice.
    writes.length = 0;
    await failover.check();
    expect(writes).toEqual([]);
  });

  it("with no room anywhere, shows the reset time and continues in the same pane when it resets", async () => {
    vi.useFakeTimers({ now: NOW });
    const { failover, writes, notes } = setup(() => usage(95, 50));
    await failover.check();
    expect(writes).toEqual([]);
    expect(notes.at(-1)).toMatch(/^limit หมดทุกบัญชี · ทำต่อเองเวลา /);

    const later = NOW + 3600_000 + 61_000;
    (failover as unknown as { d: { now: () => number } }).d.now = () => later;
    await vi.advanceTimersByTimeAsync(3600_000 + 61_000);
    expect(writes).toEqual([CONTINUE_PROMPT, "\r"]);
    expect(notes).toContain("limit รีเซ็ตแล้ว · ทำต่อบนบัญชีเดิม");
  });

  it("never bounces the chat back to an account that just ran out, even when its bars are unknown", async () => {
    vi.useFakeTimers({ now: NOW });
    const { failover, writes, notes, state, revive } = setup(() => null);
    await failover.check(); // A runs out: moves to B (unknown bars count as room)
    expect(writes.at(-1)).toContain(`claude --resume ${SID}`);

    // Now on B, B runs out too: A is still out until its own reset, so wait instead of moving back.
    revive();
    Object.assign(state, { configDir: dirB(), pid: 5151 });
    writeFileSync(join(dirB(), "projects", PROJECT, `${SID}.jsonl`), `${limitEntry("hit-1", RESET)}\n${userEntry}\n${limitEntry("hit-2", RESET + 600)}\n`);
    writes.length = 0;
    await failover.check();
    expect(writes).toEqual([]);
    expect(notes.at(-1)).toMatch(/^limit หมดทุกบัญชี/);
  });

  it("the owner's switch moves a healthy chat with no prompt, even with auto failover off", async () => {
    const { failover, writes, notes, presented } = setup(() => usage(10, 10));
    (failover as unknown as { d: { enabled: () => boolean } }).d.enabled = () => false;
    writeFileSync(join(dirA(), "projects", PROJECT, `${SID}.jsonl`), `${userEntry}\n${reply}\n`);
    expect(await failover.switchTo("surface:7", "Claude B")).toBeNull();

    expect(existsSync(join(dirB(), "projects", PROJECT, SID, "subagents", "agent-1.jsonl"))).toBe(true);
    expect(writes.slice(0, 3)).toEqual(["\x03", "\x03", "\x03"]);
    expect(writes[3]).toBe(delegateLaunchLine(profiles()[1]!, "D:\\work\\app", "", SID));
    expect(presented).toEqual(["Claude B"]);
    expect(notes.at(-1)).toBe("สลับไป Claude B แล้ว");
    expect(readFileSync(join(home, "limit-failover.log"), "utf8")).toMatch(/surface:7\tClaude A\tClaude B\tswitched by the owner/);
  });

  it("the owner's switch off a limit asks it to carry on, and auto failover does not move it again", async () => {
    const { failover, writes, state, revive } = setup(() => usage(10, 10));
    expect(await failover.switchTo("surface:7", "b")).toBeNull();
    expect(writes[3]).toBe(delegateLaunchLine(profiles()[1]!, "D:\\work\\app", MANUAL_CONTINUE_PROMPT, SID));

    // Now on B, its copy still ends with A's hit: that is not B running out.
    revive();
    Object.assign(state, { configDir: dirB(), pid: 5151 });
    writes.length = 0;
    await failover.check();
    expect(writes).toEqual([]);
  });

  it("the owner's switch refuses, with the reason, while working, onto the same account, or onto an unknown one", async () => {
    const { failover, writes } = setup(() => usage(10, 10));
    expect(await failover.switchTo("surface:7", "Claude A")).toBe("ช่องนี้ใช้ Claude A อยู่แล้ว");
    expect(await failover.switchTo("surface:7", "Claude Z")).toBe("ไม่พบบัญชี Claude Z");
    (failover as unknown as { d: { statusOf: () => string } }).d.statusOf = () => "running";
    expect(await failover.switchTo("surface:7", "Claude B")).toMatch(/กำลังทำงาน/);
    expect(writes).toEqual([]);
  });

  it("when the new account's Claude offers only Exit, resumes the chat on its own account and says so", async () => {
    const { failover, writes, notes, presented, state } = setup(() => usage(10, 10));
    state.menu = "no-copy";
    expect(await failover.switchTo("surface:7", "Claude B")).toMatch(/^Claude B ไม่รับแชทนี้/);
    expect(writes[3]).toBe(delegateLaunchLine(profiles()[1]!, "D:\\work\\app", MANUAL_CONTINUE_PROMPT, SID));
    expect(writes[4]).toBe(delegateLaunchLine(profiles()[0]!, "D:\\work\\app", "", SID));
    expect(presented).toEqual([]);
    expect(notes.at(-1)).toBe("ย้ายไม่ได้ · Claude B ไม่รับแชทนี้ · กลับมาใช้ Claude A");
  });

  it("auto failover never retries an account that refused the chat: it waits for the reset instead", async () => {
    const { failover, writes, notes, state } = setup(() => usage(10, 10));
    state.menu = "no-copy";
    await failover.check();
    expect(writes.filter((w) => w.includes("--resume"))).toHaveLength(2); // there, and back
    expect(notes.at(-1)).toMatch(/^limit หมดทุกบัญชี/);
    expect((failover as unknown as { refused: Map<string, Set<string>> }).refused.get(SID)?.size).toBe(1);
  });

  it("stuck on the account menu: leaves the pane to the owner with a note, no second launch", async () => {
    const { failover, writes, notes, state } = setup(() => usage(10, 10));
    state.menu = "stuck";
    expect(await failover.switchTo("surface:7", "Claude B")).toMatch(/ค้างที่หน้าถามบัญชี/);
    expect(writes.filter((w) => w.includes("--resume"))).toHaveLength(1);
    expect(notes.at(-1)).toBe("ย้ายไป Claude B ค้างที่หน้าถามบัญชี · ดูหน้าจอช่องนี้");
  });

  it("the owner's switch refuses while unsent text sits in the input box", async () => {
    const { failover, writes, state } = setup(() => usage(10, 10));
    state.pending = true;
    expect(await failover.switchTo("surface:7", "Claude B")).toMatch(/ข้อความพิมพ์ค้าง/);
    expect(writes).toEqual([]);
  });

  it("does not move while the pane is working", async () => {
    const { failover, writes } = setup(() => usage(10, 10));
    (failover as unknown as { d: { statusOf: () => string } }).d.statusOf = () => "running";
    await failover.check();
    expect(writes).toEqual([]);
  });
});

it("copyChat replaces an older copy in the target account", () => {
  const home = mkdtempSync(join(tmpdir(), "failover-copy-"));
  const src = join(home, "a", "projects", PROJECT, `${SID}.jsonl`);
  mkdirSync(join(home, "a", "projects", PROJECT), { recursive: true });
  mkdirSync(join(home, "b", "projects", PROJECT), { recursive: true });
  writeFileSync(src, "new\n");
  writeFileSync(join(home, "b", "projects", PROJECT, `${SID}.jsonl`), "old\n");
  expect(readFileSync(copyChat(src, join(home, "b")), "utf8")).toBe("new\n");
});
