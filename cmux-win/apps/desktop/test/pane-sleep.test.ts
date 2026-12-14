import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PaneSleep, hasPendingTimer, sleepBlocker, type PaneFacts, type PaneView } from "../src/main/agents/pane-sleep";
import type { PaneSleepInfo } from "../src/shared/ipc";

const MIN = 60_000;
const LIMIT = 30 * MIN;
/** A Claude pane nobody has touched for 31 minutes: may sleep. */
const idle: PaneFacts = {
  claude: true, resumeLine: "claude --resume x", status: "idle", doneUnread: false, focused: false,
  pendingInput: false, hasChildren: false, timer: false, idleMs: 31 * MIN,
};

describe("which idle Claude pane may sleep (owner 2026-12-14)", () => {
  it("sleeps an idle Claude pane after 30 minutes, not a moment earlier", () => {
    expect(sleepBlocker(idle, LIMIT)).toBeNull();
    expect(sleepBlocker({ ...idle, idleMs: LIMIT }, LIMIT)).toBeNull();
    expect(sleepBlocker({ ...idle, idleMs: LIMIT - 1 }, LIMIT)).toBe("recently active");
  });

  it("0 minutes in cmux.json switches sleep off", () => {
    expect(sleepBlocker(idle, 0)).toBe("off");
  });

  it.each<[string, Partial<PaneFacts>]>([
    ["busy", { status: "running" }],
    ["busy", { status: "awaiting-input" }],
    ["unread done", { doneUnread: true }],
    ["child processes", { hasChildren: true }],
    ["timer", { timer: true }],
    ["focused", { focused: true }],
    ["not a Claude pane", { claude: false }],
    ["no resume line", { resumeLine: null }],
    ["pending input", { pendingInput: true }],
  ])("never sleeps a pane that is %s", (reason, change) => {
    expect(sleepBlocker({ ...idle, ...change }, LIMIT)).toBe(reason);
  });
});

const toolUse = (name: string, input: Record<string, unknown>, timestamp = "2026-12-14T05:00:00Z") =>
  JSON.stringify({ type: "assistant", timestamp, message: { role: "assistant", content: [{ type: "tool_use", id: "t", name, input }] } });

describe("seeing a timer the chat scheduled", () => {
  const now = Date.parse("2026-12-14T05:40:00Z");
  it("a cron stays until it is deleted", () => {
    expect(hasPendingTimer(`{"half a line\n${toolUse("CronCreate", { cron: "*/5 * * * *" })}\n`, now)).toBe(true);
    expect(hasPendingTimer(`${toolUse("CronCreate", {})}\n${toolUse("CronDelete", { id: "x" })}\n`, now)).toBe(false);
  });

  it("a wakeup counts until its delay has run out, and not after a stop", () => {
    expect(hasPendingTimer(`${toolUse("ScheduleWakeup", { delaySeconds: 3600 })}\n`, now)).toBe(true);
    expect(hasPendingTimer(`${toolUse("ScheduleWakeup", { delaySeconds: 1200 })}\n`, now)).toBe(false);
    expect(hasPendingTimer(`${toolUse("ScheduleWakeup", { delaySeconds: 3600 })}\n${toolUse("ScheduleWakeup", { stop: true })}\n`, now)).toBe(false);
  });

  it("a plain chat has none", () => {
    expect(hasPendingTimer(`${toolUse("Bash", { command: "ls" })}\n`, now)).toBe(false);
  });
});

describe("putting a pane to sleep and waking it", () => {
  const NOW = Date.parse("2026-12-14T06:00:00Z");
  const SID = "fa4b695b-8917-40cc-a394-d6972be5bdd2";
  const view: PaneView = { focused: false, doneUnread: false, section: "Setup การทำงาน", pane: "แบบร่างเมล", account: "Claude B", resumeLine: "Set-Location -LiteralPath 'D:\\work'; claude --resume " + SID };

  function setup(parents = new Map<number, number>([[4242, 100], [100, 1]])) {
    const home = mkdtempSync(join(tmpdir(), "pane-sleep-"));
    const file = join(home, ".claude", "projects", "D--work", `${SID}.jsonl`);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{}\n");
    utimesSync(file, (NOW - 31 * MIN) / 1000, (NOW - 31 * MIN) / 1000);
    let alive = true;
    let now = NOW;
    let chat: { sessionId: string; cwd: string; configDir: string | null; pid: number } | null = { sessionId: SID, cwd: "D:\\work", configDir: null, pid: 4242 };
    const writes: string[] = [];
    const shown: Array<PaneSleepInfo | null> = [];
    const sleeper = new PaneSleep({
      home,
      minutes: () => 30,
      surfaces: () => ["surface:7"],
      chatOf: () => chat,
      statusOf: () => "idle",
      pendingInput: () => false,
      ownerIdleMs: () => Infinity,
      view: async () => view,
      parents: async () => parents,
      write: (_id, data) => { writes.push(data); if (writes.filter((w) => w === "\x03").length === 2) { alive = false; chat = null; } },
      killTree: async () => { alive = false; },
      alive: () => alive,
      publish: (_id, info) => shown.push(info),
      answerTrust: () => {},
      logPath: join(home, "sleeping-panes.md"),
      sleep: async () => {},
      now: () => now,
    });
    return { sleeper, writes, shown, home, setNow: (t: number) => { now = t; }, setChat: (pid: number) => { chat = { sessionId: SID, cwd: "D:\\work", configDir: null, pid }; } };
  }

  it("ends Claude with Ctrl+C, shows where the pane belongs, and logs it as a table row", async () => {
    const { sleeper, writes, shown, home } = setup();
    await sleeper.check();
    expect(writes).toEqual(["\x03", "\x03", "\x03"]);
    expect(shown.at(-1)).toMatchObject({ section: "Setup การทำงาน", pane: "แบบร่างเมล", account: "Claude B", resumeLine: view.resumeLine, chat: { sessionId: SID } });
    const log = readFileSync(join(home, "sleeping-panes.md"), "utf8");
    expect(log.split("\n")[0]).toMatch(/^\| เวลา \| section/);
    expect(log).toContain(`| Setup การทำงาน | แบบร่างเมล | Claude B | surface:7 | \`${view.resumeLine}\` |`);
  });

  it("holds keys while asleep; Enter types the resume line and wakes it", async () => {
    const { sleeper, writes, shown } = setup();
    await sleeper.check();
    writes.length = 0;
    expect(sleeper.input("surface:7", "ls")).toBe(true);
    expect(writes).toEqual([]);
    expect(sleeper.input("surface:7", "\r")).toBe(true);
    expect(writes).toEqual([`${view.resumeLine}\r`]);
    expect(shown.at(-1)).toBeNull();
    expect(sleeper.input("surface:7", "x")).toBe(false);
  });

  it("an AI message wakes the pane and waits until the resumed Claude is up, however long that takes", async () => {
    const { sleeper, writes, setChat, setNow } = setup();
    await sleeper.check();
    writes.length = 0;
    expect(sleeper.holdSend("surface:7")).toBe(true);
    expect(writes).toEqual([`${view.resumeLine}\r`]);
    setNow(NOW + 10 * MIN); // resume stalled: still never typed into the bare shell
    expect(sleeper.holdSend("surface:7")).toBe(true);
    setChat(5555);
    expect(sleeper.holdSend("surface:7")).toBe(true); // Claude just started: give it time to draw its box
    setNow(NOW + 10 * MIN + 6_000);
    expect(sleeper.holdSend("surface:7")).toBe(false);
  });

  it("keeps a pane awake while claude.exe has child processes", async () => {
    const { sleeper, writes } = setup(new Map([[4242, 100], [777, 4242]]));
    await sleeper.check();
    expect(writes).toEqual([]);
  });
});
