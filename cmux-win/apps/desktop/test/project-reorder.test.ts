import { describe, expect, it } from "vitest";
import { previewShift, reorderTarget } from "../src/renderer/project-reorder";

// Four rows, 40px tall incl. gap, centres at 20/60/100/140.
const centers = [20, 60, 100, 140];

describe("project reorder preview", () => {
  it("keeps the slot until the dragged centre passes a neighbour's centre", () => {
    expect(reorderTarget(centers, 1, 60)).toBe(1);
    expect(reorderTarget(centers, 1, 99)).toBe(1);
    expect(reorderTarget(centers, 1, 101)).toBe(2);
    expect(reorderTarget(centers, 1, 19)).toBe(0);
  });

  it("clamps past the ends to the first and last slot", () => {
    expect(reorderTarget(centers, 2, -500)).toBe(0);
    expect(reorderTarget(centers, 0, 9_999)).toBe(3);
  });

  it("slides only the rows between origin and target, one row size each", () => {
    // Drag row 0 down to slot 2: rows 1 and 2 slide up.
    expect([0, 1, 2, 3].map((i) => previewShift(i, 0, 2, 40))).toEqual([0, -40, -40, 0]);
    // Drag row 3 up to slot 1: rows 1 and 2 slide down.
    expect([0, 1, 2, 3].map((i) => previewShift(i, 3, 1, 40))).toEqual([0, 40, 40, 0]);
    // No move: nothing slides.
    expect([0, 1, 2, 3].map((i) => previewShift(i, 2, 2, 40))).toEqual([0, 0, 0, 0]);
  });
});
