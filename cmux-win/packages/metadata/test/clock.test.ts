import { describe, expect, it } from "vitest";
import { withJitter } from "../src/clock.js";

describe("withJitter", () => {
  it("returns the base value unchanged when ratio is 0", () => {
    expect(withJitter(1000, 0)).toBe(1000);
  });

  it("stays within +/- ratio of the base for many samples", () => {
    for (let i = 0; i < 200; i++) {
      const value = withJitter(60_000, 0.15, () => i / 200);
      expect(value).toBeGreaterThanOrEqual(60_000 - 60_000 * 0.15 - 1e-9);
      expect(value).toBeLessThanOrEqual(60_000 + 60_000 * 0.15 + 1e-9);
    }
  });

  it("random()=0 gives the lowest bound and random()=~1 gives close to the highest bound", () => {
    expect(withJitter(1000, 0.1, () => 0)).toBeCloseTo(900, 5);
    expect(withJitter(1000, 0.1, () => 1)).toBeCloseTo(1100, 5);
  });
});
