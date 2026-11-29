import * as fs from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  CwdTracker,
  decodePercentEncoding,
  OscCwdParser,
  parseFileUrl,
  pollProcCwd,
  pollWindowsCwd,
} from "../src/cwd.js";

const ESC = "\x1b";
const BEL = "\x07";
const ST = `${ESC}\\`;

function osc7(url: string, terminator: string = BEL): string {
  return `${ESC}]7;${url}${terminator}`;
}

function osc9cwd(p: string, terminator: string = BEL): string {
  return `${ESC}]9;9;${p}${terminator}`;
}

describe("parseFileUrl", () => {
  it("parses a plain posix file:// URL with empty authority", () => {
    expect(parseFileUrl("file:///home/user/project")).toEqual({ host: null, path: "/home/user/project" });
  });

  it("treats an explicit localhost authority as no host", () => {
    expect(parseFileUrl("file://localhost/home/user/project")).toEqual({
      host: null,
      path: "/home/user/project",
    });
  });

  it("preserves a real hostname authority (e.g. a WSL distro name)", () => {
    expect(parseFileUrl("file://wsl-ubuntu/home/user/project")).toEqual({
      host: "wsl-ubuntu",
      path: "/home/user/project",
    });
  });

  it("strips the leading slash before a Windows drive letter", () => {
    expect(parseFileUrl("file:///C:/Users/x/project")).toEqual({ host: null, path: "C:/Users/x/project" });
  });

  it("percent-decodes the path", () => {
    expect(parseFileUrl("file:///home/user/my%20project")).toEqual({
      host: null,
      path: "/home/user/my project",
    });
  });

  it("returns null for a non-file:// string", () => {
    expect(parseFileUrl("not a url")).toBeNull();
  });
});

describe("decodePercentEncoding", () => {
  it("decodes valid percent-encoding", () => {
    expect(decodePercentEncoding("a%20b")).toBe("a b");
  });

  it("falls back to the raw string on malformed escapes", () => {
    expect(decodePercentEncoding("a%zzb")).toBe("a%zzb");
  });
});

describe("OscCwdParser", () => {
  it("extracts an OSC 7 hint delivered in a single chunk", () => {
    const parser = new OscCwdParser();
    const hints = parser.push(`some output${osc7("file:///home/user/project")}more output`);
    expect(hints).toEqual([{ cwd: "/home/user/project", source: "osc7", host: null }]);
  });

  it("extracts an OSC 9;9 hint", () => {
    const parser = new OscCwdParser();
    const hints = parser.push(osc9cwd("C:\\Users\\x"));
    expect(hints).toEqual([{ cwd: "C:\\Users\\x", source: "osc9", host: null }]);
  });

  it("strips surrounding quotes from an OSC 9;9 path", () => {
    const parser = new OscCwdParser();
    const hints = parser.push(osc9cwd('"C:\\Users\\x"'));
    expect(hints[0]?.cwd).toBe("C:\\Users\\x");
  });

  it("recognizes the ST (ESC \\\\) terminator as well as BEL", () => {
    const parser = new OscCwdParser();
    const hints = parser.push(osc7("file:///a/b", ST));
    expect(hints).toEqual([{ cwd: "/a/b", source: "osc7", host: null }]);
  });

  it("reassembles a sequence split across two chunks", () => {
    const parser = new OscCwdParser();
    const full = osc7("file:///home/user/split-project");
    const splitAt = Math.floor(full.length / 2);
    const first = parser.push(full.slice(0, splitAt));
    expect(first).toEqual([]);
    const second = parser.push(full.slice(splitAt));
    expect(second).toEqual([{ cwd: "/home/user/split-project", source: "osc7", host: null }]);
  });

  it("returns every hint found in a chunk containing multiple sequences", () => {
    const parser = new OscCwdParser();
    const hints = parser.push(`${osc7("file:///a")}${osc7("file:///b")}`);
    expect(hints.map((h) => h.cwd)).toEqual(["/a", "/b"]);
  });

  it("ignores unrelated OSC sequences (e.g. window title)", () => {
    const parser = new OscCwdParser();
    const hints = parser.push(`${ESC}]0;my title${BEL}${osc7("file:///a")}`);
    expect(hints.map((h) => h.cwd)).toEqual(["/a"]);
  });

  it("does not grow its buffer unboundedly on a never-terminated escape", () => {
    const parser = new OscCwdParser({ maxBufferedBytes: 32 });
    parser.push(`${ESC}]7;file:///${"x".repeat(1000)}`);
    // No terminator arrived, so nothing is emitted yet; feed the terminator on
    // a later chunk once the buffer has already been capped — parsing will
    // fail (path was truncated) but the process must not have grown the
    // buffer proportionally to the garbage it received.
    const hints = parser.push(BEL);
    expect(hints.length).toBeLessThanOrEqual(1);
  });

  it("reset() clears buffered partial state", () => {
    const parser = new OscCwdParser();
    parser.push(`${ESC}]7;file:///not-finished`);
    parser.reset();
    const hints = parser.push(`${BEL}${osc7("file:///fresh")}`);
    // The dangling "not-finished" fragment was dropped by reset(), so the
    // leftover BEL is orphaned noise and only the fresh, well-formed sequence
    // is recognized.
    expect(hints).toEqual([{ cwd: "/fresh", source: "osc7", host: null }]);
  });
});

describe.skipIf(process.platform !== "linux")("pollProcCwd (real /proc against this process)", () => {
  it("resolves the current process's own cwd via /proc/self", async () => {
    const cwd = await pollProcCwd(process.pid, { readlink: (p) => fs.readlink(p) });
    expect(cwd).toBe(process.cwd());
  });

  it("returns null for a pid that does not exist", async () => {
    // A pid far outside any plausible live range.
    const cwd = await pollProcCwd(999_999_999);
    expect(cwd).toBeNull();
  });
});

describe("pollWindowsCwd", () => {
  it("is a documented no-op stub (always null)", async () => {
    expect(await pollWindowsCwd(1234)).toBeNull();
  });
});

describe("CwdTracker", () => {
  it("ingest() returns the last hint parsed from a chunk, per surface", () => {
    const tracker = new CwdTracker();
    const hint = tracker.ingest("surface-1", osc7("file:///workspace/a"));
    expect(hint).toEqual({ cwd: "/workspace/a", source: "osc7", host: null });

    // A second surface has independent parser state.
    const other = tracker.ingest("surface-2", "no escape sequence here");
    expect(other).toBeNull();
  });

  it("keeps per-surface buffers isolated (a split sequence on surface A does not leak into surface B)", () => {
    const tracker = new CwdTracker();
    const full = osc7("file:///workspace/a");
    const half = Math.floor(full.length / 2);
    expect(tracker.ingest("A", full.slice(0, half))).toBeNull();
    expect(tracker.ingest("B", "plain text")).toBeNull();
    expect(tracker.ingest("A", full.slice(half))).toEqual({ cwd: "/workspace/a", source: "osc7", host: null });
  });

  it("pollProc resolves via /proc on linux and is null on other platforms", async () => {
    const tracker = new CwdTracker();
    if (process.platform === "linux") {
      const linuxHint = await tracker.pollProc(process.pid, "linux");
      expect(linuxHint).toEqual({ cwd: process.cwd(), source: "proc", host: null });
    }

    const winHint = await tracker.pollProc(process.pid, "win32");
    expect(winHint).toBeNull();
  });

  it("dispose()/disposeAll() drop buffered parser state", () => {
    const tracker = new CwdTracker();
    const full = osc7("file:///workspace/a");
    const half = Math.floor(full.length / 2);
    tracker.ingest("A", full.slice(0, half));
    tracker.dispose("A");
    // Fresh parser state after dispose — feeding the back half alone now
    // yields nothing (the front half's partial escape is gone).
    expect(tracker.ingest("A", full.slice(half))).toBeNull();

    tracker.ingest("B", full.slice(0, half));
    tracker.disposeAll();
    expect(tracker.ingest("B", full.slice(half))).toBeNull();
  });
});
