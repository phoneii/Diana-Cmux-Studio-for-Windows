import { describe, expect, it } from "vitest";
import {
  parseFlag,
  parseGlobalArgs,
  parseOption,
  parseRepeatedOption,
  unescapeSendText,
} from "../src/args.js";
import { CLIError } from "../src/errors.js";
import { classifyHandle } from "../src/refs.js";
import { formatIDs, textHandle } from "../src/format.js";

describe("parseGlobalArgs", () => {
  it("parses global options before the command", () => {
    const parsed = parseGlobalArgs([
      "--socket",
      "/tmp/x.sock",
      "--password",
      "pw",
      "--window",
      "window:1",
      "ping",
    ]);
    expect(parsed.socket).toBe("/tmp/x.sock");
    expect(parsed.password).toBe("pw");
    expect(parsed.window).toBe("window:1");
    expect(parsed.command).toBe("ping");
    expect(parsed.commandArgs).toEqual([]);
  });

  it("accepts --json and --id-format before or after the command", () => {
    expect(parseGlobalArgs(["--json", "list-workspaces"]).json).toBe(true);
    const after = parseGlobalArgs(["list-workspaces", "--json", "--id-format", "uuids"]);
    expect(after.json).toBe(true);
    expect(after.idFormat).toBe("uuids");
    expect(after.commandArgs).toEqual([]);
  });

  it("stops presentation-option extraction at a bare -- (negative probes)", () => {
    const parsed = parseGlobalArgs(["send", "--", "--json", "hello"]);
    expect(parsed.json).toBe(false);
    expect(parsed.commandArgs).toEqual(["--", "--json", "hello"]);
  });

  it("flags help and version without a command", () => {
    expect(parseGlobalArgs(["--help"]).wantsHelp).toBe(true);
    expect(parseGlobalArgs(["-h"]).wantsHelp).toBe(true);
    expect(parseGlobalArgs(["--version"]).wantsVersion).toBe(true);
    expect(parseGlobalArgs(["-v"]).wantsVersion).toBe(true);
  });

  it("rejects unknown global options and invalid id formats", () => {
    expect(() => parseGlobalArgs(["--bogus", "ping"])).toThrow(CLIError);
    expect(() => parseGlobalArgs(["--id-format", "wrong", "ping"])).toThrow(CLIError);
    expect(() => parseGlobalArgs(["--socket"])).toThrow(CLIError);
  });
});

describe("option helpers", () => {
  it("parseOption extracts the first occurrence and keeps the rest", () => {
    const { value, rest } = parseOption(["--workspace", "workspace:2", "text"], "--workspace");
    expect(value).toBe("workspace:2");
    expect(rest).toEqual(["text"]);
  });

  it("parseOption ignores tokens after a bare --", () => {
    const { value, rest } = parseOption(["--", "--workspace", "x"], "--workspace");
    expect(value).toBeUndefined();
    expect(rest).toEqual(["--", "--workspace", "x"]);
  });

  it("parseRepeatedOption collects every occurrence", () => {
    const { values, rest } = parseRepeatedOption(
      ["--env", "A=1", "--env", "B=2", "tail"],
      "--env",
    );
    expect(values).toEqual(["A=1", "B=2"]);
    expect(rest).toEqual(["tail"]);
  });

  it("parseFlag removes the flag", () => {
    const { present, rest } = parseFlag(["--no-caller", "x"], "--no-caller");
    expect(present).toBe(true);
    expect(rest).toEqual(["x"]);
  });
});

describe("unescapeSendText", () => {
  it("unescapes \\n \\r \\t \\e and \\\\", () => {
    expect(unescapeSendText("a\\nb\\tc\\rd\\\\e")).toBe("a\nb\tc\rd\\e");
    expect(unescapeSendText("esc\\e[0m")).toBe("esc[0m");
    expect(unescapeSendText("plain")).toBe("plain");
    expect(unescapeSendText("trailing\\")).toBe("trailing\\");
  });
});

describe("classifyHandle", () => {
  it("classifies UUIDs, refs, and indexes", () => {
    expect(classifyHandle("9B6920C1-6C29-4C27-A069-78CF285F932A")).toBe("uuid");
    expect(classifyHandle("workspace:1")).toBe("ref");
    expect(classifyHandle("surface:12")).toBe("ref");
    expect(classifyHandle("2")).toBe("index");
    expect(classifyHandle("nope")).toBe("invalid");
    expect(classifyHandle("bogus:1")).toBe("invalid");
  });
});

describe("formatIDs / textHandle", () => {
  const row = {
    id: "9B6920C1-6C29-4C27-A069-78CF285F932A",
    ref: "workspace:1",
    window_id: "83F4E6A4-5246-4DB8-A412-9CE7B059FA6C",
    window_ref: "window:1",
    title: "main",
  };

  it("keeps both forms by default wire shape", () => {
    expect(formatIDs(row, "both")).toEqual(row);
  });

  it("drops UUID keys in refs mode when a ref sibling exists", () => {
    expect(formatIDs(row, "refs")).toEqual({
      ref: "workspace:1",
      window_ref: "window:1",
      title: "main",
    });
  });

  it("drops ref keys in uuids mode", () => {
    expect(formatIDs(row, "uuids")).toEqual({
      id: row.id,
      window_id: row.window_id,
      title: "main",
    });
  });

  it("recurses into arrays", () => {
    expect(formatIDs({ items: [row] }, "refs")).toEqual({
      items: [{ ref: "workspace:1", window_ref: "window:1", title: "main" }],
    });
  });

  it("textHandle honors the id format", () => {
    expect(textHandle(row, "refs")).toBe("workspace:1");
    expect(textHandle(row, "uuids")).toBe(row.id);
    expect(textHandle(row, "both")).toBe(`workspace:1 ${row.id}`);
  });

  it("textHandle supports kind-prefixed keys", () => {
    const payload = { workspace_id: row.id, workspace_ref: "workspace:3" };
    expect(textHandle(payload, "refs", "workspace")).toBe("workspace:3");
  });
});
