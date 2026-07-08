import { describe, expect, it } from "vitest";
import { LineDecoder } from "../src/wire/framing.js";

describe("LineDecoder", () => {
  it("splits on bare \\n and buffers partial lines", () => {
    const decoder = new LineDecoder();
    expect(decoder.push(Buffer.from("hello\nwor"))).toEqual({
      lines: ["hello"],
      overflow: false,
    });
    expect(decoder.push(Buffer.from("ld\n"))).toEqual({ lines: ["world"], overflow: false });
  });

  it("does not treat CRLF as a terminator boundary (\\r stays in the line)", () => {
    const decoder = new LineDecoder();
    const { lines } = decoder.push(Buffer.from("ping\r\n"));
    expect(lines).toEqual(["ping\r"]);
  });

  it("emits empty lines (the dispatcher skips them)", () => {
    const decoder = new LineDecoder();
    expect(decoder.push(Buffer.from("\n\na\n")).lines).toEqual(["", "", "a"]);
  });

  it("handles multi-byte UTF-8 split across chunks", () => {
    const decoder = new LineDecoder();
    const bytes = Buffer.from("héllo\n", "utf8");
    const first = decoder.push(bytes.subarray(0, 2)); // splits the é
    expect(first.lines).toEqual([]);
    const second = decoder.push(bytes.subarray(2));
    expect(second.lines).toEqual(["héllo"]);
  });

  it("drops a line that is not valid UTF-8", () => {
    const decoder = new LineDecoder();
    const { lines } = decoder.push(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("\nok\n")]));
    expect(lines).toEqual(["ok"]);
  });

  it("flags overflow for an oversized completed line", () => {
    const decoder = new LineDecoder(8);
    const { lines, overflow } = decoder.push(Buffer.from("012345678\nok\n"));
    expect(overflow).toBe(true);
    expect(lines).toEqual(["ok"]);
  });

  it("flags overflow for oversized buffered data without a newline", () => {
    const decoder = new LineDecoder(8);
    expect(decoder.push(Buffer.from("0123")).overflow).toBe(false);
    expect(decoder.push(Buffer.from("456789")).overflow).toBe(true);
    // Buffer resets after overflow.
    expect(decoder.push(Buffer.from("ok\n")).lines).toEqual(["ok"]);
  });
});
