import { describe, it, expect } from "vitest";
import { isNoOpResize } from "../src/lib/resize-guard.js";

describe("resize-guard", () => {
  it("treats an identical size as a no-op", () => {
    expect(isNoOpResize({ cols: 80, rows: 24 }, { cols: 80, rows: 24 })).toBe(true);
  });

  it("forwards a column change", () => {
    expect(isNoOpResize({ cols: 80, rows: 24 }, { cols: 120, rows: 24 })).toBe(false);
  });

  it("forwards a row change", () => {
    expect(isNoOpResize({ cols: 80, rows: 24 }, { cols: 80, rows: 40 })).toBe(false);
  });

  it("forwards a change in both dimensions", () => {
    expect(isNoOpResize({ cols: 80, rows: 24 }, { cols: 100, rows: 30 })).toBe(false);
  });
});
