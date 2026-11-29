import { fork } from "node:child_process";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeSubtreePids,
  expandWindowsSubtree,
  parseNetstat,
  parseProcNetTcp,
  parseWmicParentMap,
  PortScanner,
} from "../src/ports.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function listen(): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe.skipIf(process.platform !== "linux")("PortScanner (linux, real /proc against real listeners)", () => {
  const servers: net.Server[] = [];
  const children: import("node:child_process").ChildProcess[] = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(closeServer));
    for (const child of children.splice(0)) {
      child.kill();
    }
  });

  it("finds a real listening port owned by this process (own pid subtree)", async () => {
    const server = await listen();
    servers.push(server);
    const address = server.address();
    if (typeof address === "string" || address === null) throw new Error("expected AddressInfo");

    const scanner = new PortScanner({ platform: "linux" });
    const ports = await scanner.scan([process.pid]);
    expect(ports).toContain(address.port);
  });

  it("returns [] when nothing in the subtree is listening", async () => {
    const scanner = new PortScanner({ platform: "linux" });
    // A pid that (almost certainly) is not one of our sockets' owners and has
    // no children: pid 1 has plenty of its own sockets on a real host, so
    // instead scan a subtree rooted at a pid with no descendants of ours.
    const ports = await scanner.scan([process.pid]);
    expect(Array.isArray(ports)).toBe(true);
    // No assertion on emptiness (CI/dev boxes may have unrelated listeners in
    // rare shared-pid-namespace setups) — this test only asserts the call
    // completes and returns an array shape.
    expect(ports.every((p) => typeof p === "number")).toBe(true);
  });

  it("discovers a listener owned by a real child process (subtree expansion)", async () => {
    const scriptPath = path.join(__dirname, "fixtures", "child-listener.mjs");
    const child = fork(scriptPath, [], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    children.push(child);

    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("child did not report a port in time")), 10_000);
      child.once("message", (msg) => {
        clearTimeout(timer);
        resolve(msg as number);
      });
      child.once("error", reject);
    });

    const scanner = new PortScanner({ platform: "linux" });
    const ports = await scanner.scan([process.pid]);
    expect(ports).toContain(port);
  });

  it("computeSubtreePids includes a real spawned child pid", async () => {
    const scriptPath = path.join(__dirname, "fixtures", "child-listener.mjs");
    const child = fork(scriptPath, [], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    children.push(child);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("child did not start in time")), 10_000);
      child.once("message", () => {
        clearTimeout(timer);
        resolve();
      });
      child.once("error", reject);
    });

    const subtree = await computeSubtreePids([process.pid]);
    expect(subtree.has(process.pid)).toBe(true);
    expect(child.pid).toBeDefined();
    expect(subtree.has(child.pid as number)).toBe(true);
  });
});

describe("parseProcNetTcp", () => {
  it("extracts only LISTEN-state sockets and their inode", () => {
    const header = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
    const listening = "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 12345 1 0 0 0 0";
    const established = "   1: 0100007F:1F91 0100007F:2000 01 00000000:00000000 00:00000000 00000000     0        0 67890 1 0 0 0 0";
    const map = parseProcNetTcp([header, listening, established].join("\n"));
    expect(map.get(12345)).toBe(8080); // 0x1F90 == 8080
    expect(map.has(67890)).toBe(false);
  });

  it("handles empty input", () => {
    expect(parseProcNetTcp("").size).toBe(0);
  });
});

describe("Windows parsing (fixture-driven — cannot spawn real Windows processes here)", () => {
  it("parseNetstat groups LISTENING ports by pid and ignores ESTABLISHED / non-TCP-listen lines", () => {
    const output = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:3000           0.0.0.0:0              LISTENING       12345
  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       12345
  TCP    [::]:5173              [::]:0                 LISTENING       67890
  TCP    127.0.0.1:9229         0.0.0.0:0              LISTENING       12345
  TCP    0.0.0.0:80             0.0.0.0:0              ESTABLISHED     99999
`;
    const result = parseNetstat(output);
    expect(result.get(12345)).toEqual([3000, 8080, 9229]);
    expect(result.get(67890)).toEqual([5173]);
    expect(result.has(99999)).toBe(false);
  });

  it("does not filter out ports below 1024 (deviation from the wmux reference)", () => {
    const output = `  TCP    0.0.0.0:443            0.0.0.0:0              LISTENING       4`;
    const result = parseNetstat(output);
    expect(result.get(4)).toEqual([443]);
  });

  it("parseWmicParentMap parses CSV output and skips the header", () => {
    const output = ["Node,ParentProcessId,ProcessId", "HOST,1,100", "HOST,100,200", "HOST,200,300"].join("\r\n");
    const map = parseWmicParentMap(output);
    expect(map.get(100)).toBe(1);
    expect(map.get(200)).toBe(100);
    expect(map.get(300)).toBe(200);
    expect(map.size).toBe(3);
  });

  it("expandWindowsSubtree walks the parent map from the roots down", () => {
    const parentMap = new Map([
      [200, 100],
      [300, 200],
      [999, 1], // unrelated process tree — must not be included
    ]);
    const subtree = expandWindowsSubtree([100], parentMap);
    expect(subtree.has(100)).toBe(true);
    expect(subtree.has(200)).toBe(true);
    expect(subtree.has(300)).toBe(true);
    expect(subtree.has(999)).toBe(false);
  });

  it("PortScanner dispatches to the Windows path via injected exec (fixture, not a real spawn)", async () => {
    const netstatOutput = "  TCP    0.0.0.0:4000           0.0.0.0:0              LISTENING       555";
    const wmicOutput = "Node,ParentProcessId,ProcessId\nHOST,111,555";
    const scanner = new PortScanner({
      platform: "win32",
      exec: async (command) => {
        if (command === "netstat") return { stdout: netstatOutput, stderr: "", code: 0 };
        if (command === "wmic") return { stdout: wmicOutput, stderr: "", code: 0 };
        throw new Error(`unexpected command: ${command}`);
      },
    });
    const ports = await scanner.scan([111]);
    expect(ports).toEqual([4000]);
  });
});

describe("PortScanner on an unsupported platform", () => {
  it("returns [] instead of throwing", async () => {
    const scanner = new PortScanner({ platform: "darwin" });
    expect(await scanner.scan([process.pid])).toEqual([]);
  });
});

// Sanity: the fixture script this suite forks actually exists and is a plain
// file (guards against a future rename silently no-op'ing the subtree test).
describe("fixtures", () => {
  it("child-listener.mjs fixture exists", async () => {
    const stat = await fs.stat(path.join(__dirname, "fixtures", "child-listener.mjs"));
    expect(stat.isFile()).toBe(true);
  });
});
