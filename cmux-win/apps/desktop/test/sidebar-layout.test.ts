import { describe, expect, it } from "vitest";
import { clampAccountsHeight, MIN_ACCOUNTS_HEIGHT, MIN_PROJECTS_HEIGHT, paneListOpen } from "../src/renderer/sidebar-layout";

describe("sidebar pane lists (owner 2026-12-09)", () => {
  it("opens only the active project until the owner chooses", () => {
    expect(paneListOpen({}, "w1", true, false)).toBe(true);
    expect(paneListOpen({}, "w2", false, false)).toBe(false);
  });

  it("keeps the owner's choice for active and other projects", () => {
    expect(paneListOpen({ w1: false }, "w1", true, false)).toBe(false);
    expect(paneListOpen({ w2: true }, "w2", false, false)).toBe(true);
  });

  it("hides every pane list while a project is dragged", () => {
    expect(paneListOpen({ w2: true }, "w2", false, true)).toBe(false);
    expect(paneListOpen({}, "w1", true, true)).toBe(false);
  });
});

describe("Projects / Accounts splitter", () => {
  it("keeps both boxes usable", () => {
    expect(clampAccountsHeight(10, 800)).toBe(MIN_ACCOUNTS_HEIGHT);
    expect(clampAccountsHeight(5000, 800)).toBe(800 - MIN_PROJECTS_HEIGHT);
    expect(clampAccountsHeight(300.4, 800)).toBe(300);
  });

  it("never goes below the minimum in a short window", () => {
    expect(clampAccountsHeight(300, 100)).toBe(MIN_ACCOUNTS_HEIGHT);
  });
});
