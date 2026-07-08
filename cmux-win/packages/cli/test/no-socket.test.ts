/** No-socket contract probes (docs/cli-contract.md:443-476 conventions). */
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";
import type { ClientFactory, CliIO } from "../src/io.js";

function makeIO(): { io: CliIO; out: string[]; errs: string[] } {
  const out: string[] = [];
  const errs: string[] = [];
  return {
    out,
    errs,
    io: {
      stdout: (line) => out.push(line),
      stderr: (line) => errs.push(line),
      env: {},
      platform: "linux",
    },
  };
}

const noConnect: ClientFactory = () => {
  throw new Error("must not connect to a socket");
};

describe("no-socket verbs", () => {
  it("--help prints usage without a socket (probe strings)", async () => {
    for (const argv of [["--help"], ["-h"], ["help"]]) {
      const { io, out } = makeIO();
      expect(await runCli(argv, io, noConnect)).toBe(0);
      const text = out.join("\n");
      expect(text).toContain("cmux-win - control cmux-win via Unix socket");
      expect(text).toContain("open <path-or-url>...");
    }
  });

  it("--version / -v / version print the version summary", async () => {
    for (const argv of [["--version"], ["-v"], ["version"]]) {
      const { io, out } = makeIO();
      expect(await runCli(argv, io, noConnect)).toBe(0);
      expect(out[0]).toMatch(/^cmux-win \d+\.\d+\.\d+$/);
    }
  });

  it("welcome prints the welcome screen (probe strings)", async () => {
    const { io, out } = makeIO();
    expect(await runCli(["welcome"], io, noConnect)).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Toggle Left Sidebar");
    expect(text).toContain("Toggle Right Sidebar");
  });

  it("per-verb --help prints usage without a socket", async () => {
    const expectations: Array<[string, string]> = [
      ["ping", "Usage: cmux-win ping"],
      ["capabilities", "Usage: cmux-win capabilities"],
      ["identify", "Usage: cmux-win identify"],
      ["list-workspaces", "Usage: cmux-win list-workspaces"],
      ["new-workspace", "Usage: cmux-win new-workspace"],
      ["select-workspace", "Usage: cmux-win select-workspace"],
      ["close-workspace", "Usage: cmux-win close-workspace"],
      ["list-surfaces", "Usage: cmux-win list-surfaces"],
      ["send", "Usage: cmux-win send"],
      ["notify", "Usage: cmux-win notify"],
      ["welcome", "Usage: cmux-win welcome"],
    ];
    for (const [verb, expected] of expectations) {
      const { io, out } = makeIO();
      expect(await runCli([verb, "--help"], io, noConnect)).toBe(0);
      expect(out[0]).toContain(expected);
    }
  });

  it("a forwarded --help after -- does NOT print help (negative probe)", async () => {
    const { io, out, errs } = makeIO();
    // `send -- --help` forwards --help as payload; with no socket configured
    // this fails before connecting rather than printing usage.
    const code = await runCli(["send", "--", "--help"], io, noConnect);
    expect(code).toBe(1);
    expect(out.join("\n")).not.toContain("Usage: cmux-win send");
    expect(errs.length).toBeGreaterThan(0);
  });

  it("bare invocation prints help", async () => {
    const { io, out } = makeIO();
    expect(await runCli([], io, noConnect)).toBe(0);
    expect(out.join("\n")).toContain("cmux-win - control cmux-win via Unix socket");
  });
});
