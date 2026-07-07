import { describe, expect, it } from "vitest";
import {
  ENCODE_FAILURE_RESPONSE,
  encodeError,
  encodeOk,
  encodeResponseForDefect,
  encodeResult,
  encodeValue,
  err,
  ok,
  parseRequestLenient,
  parseRequestStrict,
} from "../src/wire/codec.js";

describe("parseRequestLenient", () => {
  it("decodes the docs/events.md envelope example", () => {
    const request = parseRequestLenient(
      '{"id":"client-1","method":"events.stream","params":{"after_seq":123,"categories":["notification","feed"]}}',
    );
    expect(request).not.toBeNull();
    expect(request!.id).toBe("client-1");
    expect(request!.method).toBe("events.stream");
    expect(request!.params).toEqual({ after_seq: 123, categories: ["notification", "feed"] });
  });

  it("returns null for non-{ lines (the v1/v2 discriminator)", () => {
    expect(parseRequestLenient("ping")).toBeNull();
    expect(parseRequestLenient("auth secret")).toBeNull();
  });

  it("returns null for arrays, invalid JSON, and empty method", () => {
    expect(parseRequestLenient("[1,2]")).toBeNull();
    expect(parseRequestLenient("{nope}")).toBeNull();
    expect(parseRequestLenient('{"id":1}')).toBeNull();
    expect(parseRequestLenient('{"method":"   "}')).toBeNull();
  });

  it("trims surrounding whitespace and the method", () => {
    const request = parseRequestLenient('  {"method":"  system.ping  "}  ');
    expect(request!.method).toBe("system.ping");
  });

  it("defaults non-object params to empty (upstream request(fromObject:))", () => {
    expect(parseRequestLenient('{"method":"m","params":[1]}')!.params).toEqual({});
    expect(parseRequestLenient('{"method":"m","params":"x"}')!.params).toEqual({});
    expect(parseRequestLenient('{"method":"m"}')!.params).toEqual({});
  });
});

describe("parseRequestStrict", () => {
  it("classifies invalid JSON", () => {
    const parsed = parseRequestStrict("{broken");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.defect.kind).toBe("invalidJson");
  });

  it("classifies non-object JSON", () => {
    const parsed = parseRequestStrict('["array"]');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.defect.kind).toBe("notAnObject");
  });

  it("classifies missing method and carries the id", () => {
    const parsed = parseRequestStrict('{"id":"req-9"}');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.defect).toEqual({ kind: "missingMethod", id: "req-9" });
    }
  });

  it("classifies invalid UTF-8 bytes", () => {
    const parsed = parseRequestStrict(Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.defect.kind).toBe("invalidUtf8");
  });

  it("accepts numeric and null ids", () => {
    const withNumber = parseRequestStrict('{"id":7,"method":"m"}');
    expect(withNumber.ok && withNumber.request.id).toBe(7);
    const withNull = parseRequestStrict('{"id":null,"method":"m"}');
    expect(withNull.ok).toBe(true);
    if (withNull.ok) expect(withNull.request.id).toBeNull();
  });
});

describe("response encoding", () => {
  it("encodes ok responses with id echo", () => {
    expect(encodeOk("abc", { pong: true })).toBe('{"id":"abc","ok":true,"result":{"pong":true}}');
  });

  it("encodes a missing id as JSON null", () => {
    expect(encodeOk(undefined, {})).toBe('{"id":null,"ok":true,"result":{}}');
  });

  it("encodes errors, omitting data when absent", () => {
    expect(encodeError("x", "not_found", "Workspace not found")).toBe(
      '{"id":"x","ok":false,"error":{"code":"not_found","message":"Workspace not found"}}',
    );
    expect(
      encodeError("x", "not_found", "Workspace not found", { workspace_ref: "workspace:2" }),
    ).toBe(
      '{"id":"x","ok":false,"error":{"code":"not_found","message":"Workspace not found","data":{"workspace_ref":"workspace:2"}}}',
    );
  });

  it("collapses non-container top levels to the encode-failure response", () => {
    expect(encodeValue("just a string")).toBe(ENCODE_FAILURE_RESPONSE);
    expect(encodeValue(42)).toBe(ENCODE_FAILURE_RESPONSE);
    expect(encodeValue(null)).toBe(ENCODE_FAILURE_RESPONSE);
  });

  it("matches the upstream encode-failure constant byte-for-byte", () => {
    expect(ENCODE_FAILURE_RESPONSE).toBe(
      '{"ok":false,"error":{"code":"encode_error","message":"Failed to encode JSON"}}',
    );
  });

  it("emits single-line output for embedded newlines", () => {
    const line = encodeOk("n", { text: "a\nb" });
    expect(line.includes("\n")).toBe(false);
    expect(JSON.parse(line)).toEqual({ id: "n", ok: true, result: { text: "a\nb" } });
  });

  it("encodes parse defects with the exact upstream strings", () => {
    expect(encodeResponseForDefect({ kind: "invalidUtf8" })).toBe(
      '{"ok":false,"error":{"code":"invalid_utf8","message":"Invalid UTF-8"}}',
    );
    expect(encodeResponseForDefect({ kind: "invalidJson" })).toBe(
      '{"ok":false,"error":{"code":"parse_error","message":"Invalid JSON"}}',
    );
    expect(encodeResponseForDefect({ kind: "notAnObject" })).toBe(
      '{"ok":false,"error":{"code":"invalid_request","message":"Expected JSON object"}}',
    );
    // Only missingMethod echoes the id (upstream ControlResponseEncoder:70-97).
    expect(encodeResponseForDefect({ kind: "missingMethod", id: "e1" })).toBe(
      '{"id":"e1","ok":false,"error":{"code":"invalid_request","message":"Missing method"}}',
    );
    expect(encodeResponseForDefect({ kind: "invalidJson" }).includes('"id"')).toBe(false);
  });

  it("round-trips a request through encode/parse", () => {
    const line = encodeValue({
      id: "rt-1",
      method: "workspace.select",
      params: { workspace_id: "workspace:2" },
    });
    const parsed = parseRequestStrict(line);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.request.id).toBe("rt-1");
      expect(parsed.request.method).toBe("workspace.select");
      expect(parsed.request.params).toEqual({ workspace_id: "workspace:2" });
    }
  });

  it("encodes call results through encodeResult", () => {
    expect(encodeResult("a", ok({ pong: true }))).toBe(
      '{"id":"a","ok":true,"result":{"pong":true}}',
    );
    expect(encodeResult(undefined, err("unavailable", "TabManager not available"))).toBe(
      '{"id":null,"ok":false,"error":{"code":"unavailable","message":"TabManager not available"}}',
    );
  });
});
