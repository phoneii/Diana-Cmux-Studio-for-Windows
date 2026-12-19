import { afterEach, describe, expect, it, vi } from "vitest";
import { accountMenuStep, watchAccountMenu, type AccountMenuResult } from "../src/main/agents/account-menu";
import { CONFIRM_PAGE, COPY_MENU, EXIT_ONLY_MENU } from "./account-menu-frames";

const DOWN = "\x1b[B";
const UP = "\x1b[A";
/** The live stream draws rows with cursor moves, not newlines. */
const live = (frame: string) => frame.split("\n").map((row, i) => `\x1b[${i + 5};1H${row}`).join("");

describe("reading Claude's 'belongs to another account' menu (2026-12-19)", () => {
  it("picks 'Copy to ... and continue' from the real menu, cursor starting on Exit", () => {
    expect(accountMenuStep(COPY_MENU)).toEqual({ kind: "copy", keys: [DOWN, DOWN, "\r"] });
    expect(accountMenuStep(live(COPY_MENU))).toEqual({ kind: "copy", keys: [DOWN, DOWN, "\r"] });
  });

  it("sees a menu that offers only Exit", () => {
    expect(accountMenuStep(live(EXIT_ONLY_MENU))).toEqual({ kind: "exit-only", keys: ["\r"] });
  });

  it("waits for the whole menu, and ignores other screens", () => {
    expect(accountMenuStep(COPY_MENU.slice(0, COPY_MENU.indexOf("enter")))).toBeNull();
    expect(accountMenuStep("Do you trust the files in this folder?")).toBeNull();
  });

  it("moves to Continue on the next page, which starts on Go Back", () => {
    expect(accountMenuStep("  Continue\n❯ Go Back\n")).toEqual({ kind: "confirm", keys: [UP, "\r"] });
    expect(accountMenuStep("❯ Go Back\n  Continue\n")).toEqual({ kind: "confirm", keys: [DOWN, "\r"] });
    expect(accountMenuStep(live(CONFIRM_PAGE))).toEqual({ kind: "confirm", keys: [UP, "\r"] });
  });
});

describe("answering the menu in a pane", () => {
  afterEach(() => vi.useRealTimers());

  function pane() {
    let listener: ((chunk: string) => void) | null = null;
    const writes: string[] = [];
    const timing = { menuWaitMs: 20_000, doneWaitMs: 45_000, keyDelayMs: 900 };
    let result: AccountMenuResult | null = null;
    void watchAccountMenu((fn) => { listener = fn; return () => { listener = null; }; }, (d) => writes.push(d), timing).then((r) => { result = r; });
    return { writes, show: (s: string) => listener?.(s), result: () => result };
  }

  it("copies the chat over: Copy, then Continue, done when Claude says Copied", async () => {
    vi.useFakeTimers();
    const p = pane();
    p.show(live(COPY_MENU));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(p.writes).toEqual([DOWN, DOWN, "\r"]);
    p.show(live(CONFIRM_PAGE));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(p.writes.slice(3)).toEqual([UP, "\r"]);
    p.show("∷ Copied to owner@example.com (Example). The original stays with the account that started it.");
    await vi.advanceTimersByTimeAsync(0);
    expect(p.result()).toBe("copied");
  });

  it("with only Exit offered, exits and reports it", async () => {
    vi.useFakeTimers();
    const p = pane();
    p.show(live(EXIT_ONLY_MENU));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(p.writes).toEqual(["\r"]);
    p.show("Resume this session with:\nclaude --resume 0c2b9aee-a186-4af2-b126-d05cbbc9fe69\n");
    await vi.advanceTimersByTimeAsync(0);
    expect(p.result()).toBe("no-copy");
  });

  it("no menu: nothing typed; a menu that never finishes is stuck", async () => {
    vi.useFakeTimers();
    const quiet = pane();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(quiet.result()).toBe("none");
    expect(quiet.writes).toEqual([]);

    const stuck = pane();
    stuck.show(live(COPY_MENU));
    await vi.advanceTimersByTimeAsync(45_000);
    expect(stuck.result()).toBe("stuck");
  });
});
