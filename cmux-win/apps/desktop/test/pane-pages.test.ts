import { describe, expect, it } from "vitest";
import { pageOf } from "../src/renderer/pane-pages";

const leaves = ["a", "b", "c", "d", "e", "f"];

describe("pane pages", () => {
  it("shows six leaves as four panes and then two", () => {
    expect(pageOf(leaves, "a", 0)).toEqual({ page: 0, pages: 2, visible: leaves.slice(0, 4) });
    expect(pageOf(leaves, "e", 1)).toEqual({ page: 1, pages: 2, visible: ["e", "f"] });
  });

  it("keeps four leaves on one page", () => {
    expect(pageOf(leaves.slice(0, 4), "a", 0)).toEqual({ page: 0, pages: 1, visible: leaves.slice(0, 4) });
  });

  it("follows focus to another page in either direction", () => {
    expect(pageOf(leaves, "f", 0).page).toBe(1);
    expect(pageOf(leaves, "b", 1).page).toBe(0);
  });

  it("clamps a stale page index after panes close", () => {
    expect(pageOf(leaves.slice(0, 4), null, 1).page).toBe(0);
    expect(pageOf(leaves, null, 9).page).toBe(1);
    expect(pageOf(leaves, null, -1).page).toBe(0);
  });

  it("keeps the clamped page when focus is missing", () => {
    expect(pageOf(leaves, "closed", 1).visible).toEqual(["e", "f"]);
    expect(pageOf([], null, 1)).toEqual({ page: 0, pages: 1, visible: [] });
  });

  it("uses the first pane on a requested page without snapping back", () => {
    const next = pageOf(leaves, null, 1);
    expect(pageOf(leaves, next.visible[0]!, next.page)).toEqual(next);
  });
});
