import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isRelayFileText,
  parseRelayInfo,
  readRelayFile,
  readRelayPassword,
  relayFilePath,
  relayPasswordFilePath,
  removeRelayFiles,
  resolveRelayConnection,
  windowsRelayDir,
  writeRelayFiles,
} from "../src/relay.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cwinmux-relay-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("windowsRelayDir", () => {
  it("computes %LOCALAPPDATA%\\cwinmux\\relay", () => {
    expect(windowsRelayDir("C:\\Users\\x\\AppData\\Local")).toBe(
      "C:\\Users\\x\\AppData\\Local\\cwinmux\\relay",
    );
  });
});

describe("write + read round-trip", () => {
  it("writes relay.json + relay.pw and reads them back", () => {
    const written = writeRelayFiles(dir, { tcpPort: 51234, password: "s3cret", pid: 42 });
    expect(written.info).toMatchObject({ v: 1, tcpPort: 51234, host: "127.0.0.1", passwordRef: "file", pid: 42 });
    expect(written.passwordPath).toBe(relayPasswordFilePath(dir));

    const info = readRelayFile(relayFilePath(dir));
    expect(info.tcpPort).toBe(51234);
    expect(info.passwordRef).toBe("file");
    expect(readRelayPassword(relayFilePath(dir), info)).toBe("s3cret");
  });

  it("does not leak the password into relay.json", () => {
    writeRelayFiles(dir, { tcpPort: 51234, password: "topsecret" });
    const raw = readFileSync(relayFilePath(dir), "utf8");
    expect(raw).not.toContain("topsecret");
  });

  it("writes files with 0600 perms where supported", () => {
    writeRelayFiles(dir, { tcpPort: 51234, password: "x" });
    if (process.platform !== "win32") {
      expect(statSync(relayFilePath(dir)).mode & 0o777).toBe(0o600);
      expect(statSync(relayPasswordFilePath(dir)).mode & 0o777).toBe(0o600);
    }
  });

  it("passwordRef is 'env' and no pw file when no password given", () => {
    const written = writeRelayFiles(dir, { tcpPort: 51234 });
    expect(written.info.passwordRef).toBe("env");
    expect(written.passwordPath).toBeNull();
    expect(readRelayPassword(relayFilePath(dir), written.info)).toBeUndefined();
  });

  it("removeRelayFiles deletes both files", () => {
    writeRelayFiles(dir, { tcpPort: 1, password: "x" });
    removeRelayFiles(dir);
    expect(() => readRelayFile(relayFilePath(dir))).toThrow();
  });
});

describe("validation", () => {
  it("accepts a well-formed relay object", () => {
    expect(isRelayFileText(JSON.stringify({ v: 1, tcpPort: 5, host: "127.0.0.1", passwordRef: "file" }))).toBe(true);
  });
  it("rejects non-relay text", () => {
    expect(isRelayFileText("not json")).toBe(false);
    expect(isRelayFileText(JSON.stringify({ hello: "world" }))).toBe(false);
    expect(isRelayFileText(JSON.stringify({ v: 2, tcpPort: 5 }))).toBe(false);
    expect(isRelayFileText(JSON.stringify({ v: 1, tcpPort: 0 }))).toBe(false);
    expect(isRelayFileText(JSON.stringify({ v: 1, tcpPort: 99999 }))).toBe(false);
  });
  it("throws with a clear message on a bad port", () => {
    expect(() => parseRelayInfo(JSON.stringify({ v: 1, tcpPort: -1 }))).toThrow(/tcpPort/);
  });
});

describe("resolveRelayConnection", () => {
  it("resolves a relay file to a TCP socket ref + password", () => {
    writeRelayFiles(dir, { tcpPort: 60000, password: "pw", host: "127.0.0.1" });
    const conn = resolveRelayConnection(relayFilePath(dir));
    expect(conn).not.toBeNull();
    expect(conn!.socketRef).toBe("127.0.0.1:60000");
    expect(conn!.password).toBe("pw");
  });
  it("returns null for a non-relay regular file", () => {
    const p = join(dir, "notrelay.txt");
    writeFileSync(p, "hello");
    expect(resolveRelayConnection(p)).toBeNull();
  });
  it("returns null for a missing path", () => {
    expect(resolveRelayConnection(join(dir, "nope.json"))).toBeNull();
  });
  it("does not probe a Windows named pipe as a relay file", () => {
    expect(resolveRelayConnection("\\\\.\\pipe\\cwinmux")).toBeNull();
  });
});
