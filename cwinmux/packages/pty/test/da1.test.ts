import { describe, it, expect } from "vitest";
import { DA1_QUERY, DA1_REPLY, isDa1Query } from "../src/lib/da1.js";

describe("da1", () => {
  it("matches the bare DA1 query CSI c", () => {
    expect(isDa1Query("\x1b[c")).toBe(true);
  });

  it("matches a numeric DA1 query CSI 0 c", () => {
    expect(isDa1Query("\x1b[0c")).toBe(true);
  });

  it("matches when the query is embedded in surrounding output", () => {
    expect(isDa1Query("prompt stuff\x1b[cmore")).toBe(true);
  });

  it("does NOT match the DA1 reply form (leading ?)", () => {
    // This is our own reply; matching it would create a loop.
    expect(isDa1Query(DA1_REPLY)).toBe(false);
    expect(isDa1Query("\x1b[?62;4;9;22c")).toBe(false);
  });

  it("does NOT match DA2 (leading >)", () => {
    expect(isDa1Query("\x1b[>0c")).toBe(false);
    expect(isDa1Query("\x1b[>c")).toBe(false);
  });

  it("does NOT match DA3 (leading =)", () => {
    expect(isDa1Query("\x1b[=c")).toBe(false);
  });

  it("does NOT match plain output without an escape sequence", () => {
    expect(isDa1Query("just some text with a c in it")).toBe(false);
    expect(isDa1Query("")).toBe(false);
  });

  it("does NOT match a CSI sequence with a different final byte", () => {
    expect(isDa1Query("\x1b[2J")).toBe(false);
    expect(isDa1Query("\x1b[6n")).toBe(false); // DSR-CPR, not DA1
  });

  it("advertises VT220 + Sixel + ANSI-color attributes in the reply", () => {
    expect(DA1_REPLY).toBe("\x1b[?62;4;9;22c");
  });

  it("DA1_QUERY regex is exported and consistent with isDa1Query", () => {
    expect(DA1_QUERY.test("\x1b[c")).toBe(true);
    expect(DA1_QUERY.test("\x1b[?62c")).toBe(false);
  });
});
