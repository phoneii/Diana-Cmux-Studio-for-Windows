/**
 * `cmux-win wsl` verb tests: run the real runCli against a ControlServer that
 * registers stub `wsl.list` / `wsl.install-cli` handlers (matching the shapes
 * the desktop WslService emits), over a real unix socket + ControlClient.
 */
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ControlClient,
  ControlServer,
  ok,
  type JsonObject,
} from "@cmux-win/control-protocol";
import { runCli } from "../src/cli.js";
import type { ClientFactory, CliIO } from "../src/io.js";

const clientFactory: ClientFactory = (ref, options) => ControlClient.connect(ref, options);

let server: ControlServer;
let socketRef: string;

beforeEach(async () => {
  server = new ControlServer();
  server.register("wsl.list", () =>
    ok({
      distros: [
        { name: "Ubuntu", state: "Running", state_raw: "Running", version: 2, default: true },
        { name: "Debian", state: "Stopped", state_raw: "Stopped", version: 2, default: false },
      ],
      available: true,
    }),
  );
  server.register("wsl.install-cli", (params) => {
    const distro = String(params["distro"] ?? "");
    if (params["dry_run"] === true) {
      return ok({ distro, dry_run: true, source: "/mnt/c/x/cwinmux", commands: ['mkdir -p "$HOME/.cwinmux/bin"', 'chmod +x x'] });
    }
    return ok({ distro, installed: true, output: "cmux-win 0.1.0" });
  });
  const name = `cwinmux-wsl-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  socketRef = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  await server.listen(socketRef);
});

afterEach(async () => {
  await server.close();
});

function run(argv: string[], env: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const errs: string[] = [];
  const io: CliIO = { stdout: (l) => out.push(l), stderr: (l) => errs.push(l), env, platform: "linux" };
  return runCli(["--socket", socketRef, ...argv], io, clientFactory).then((code) => ({ code, out, errs }));
}

describe("wsl list-distros", () => {
  it("prints a distro table with the default marker", async () => {
    const { code, out } = await run(["wsl", "list-distros"]);
    expect(code).toBe(0);
    expect(out[0]).toBe("* Ubuntu  Running  v2  [default]");
    expect(out[1]).toBe("  Debian  Stopped  v2");
  });

  it("prints JSON with --json", async () => {
    const { code, out } = await run(["wsl", "list-distros", "--json"]);
    expect(code).toBe(0);
    const payload = JSON.parse(out[0]!) as JsonObject;
    expect((payload["distros"] as unknown[]).length).toBe(2);
  });
});

describe("wsl install-cli", () => {
  it("--dry-run prints the command plan", async () => {
    const { code, out } = await run(["wsl", "install-cli", "--distro", "Ubuntu", "--dry-run"]);
    expect(code).toBe(0);
    expect(out[0]).toContain("Install plan for 'Ubuntu'");
    expect(out.some((l) => l.includes("mkdir -p"))).toBe(true);
  });

  it("requires --distro", async () => {
    const { code, errs } = await run(["wsl", "install-cli"]);
    expect(code).toBe(1);
    expect(errs.join("\n")).toContain("--distro");
  });

  it("real run prints the install output", async () => {
    const { code, out } = await run(["wsl", "install-cli", "--distro", "Ubuntu"]);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("cmux-win 0.1.0");
  });
});

describe("wsl (bad subcommand)", () => {
  it("errors with usage", async () => {
    const { code, errs } = await run(["wsl", "frobnicate"]);
    expect(code).toBe(1);
    expect(errs.join("\n")).toContain("list-distros");
  });
});
