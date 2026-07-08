import { describe, expect, it } from "vitest";
import type { ExecFn, ExecResult } from "../src/exec.js";
import { PRStatusProvider } from "../src/pr.js";

function fixedExec(handlers: Record<string, (args: string[]) => ExecResult>): ExecFn {
  return async (command, args) => {
    const handler = handlers[command];
    if (!handler) return { stdout: "", stderr: `command not found: ${command}`, code: null };
    return handler(args);
  };
}

describe("PRStatusProvider", () => {
  it("is unavailable when gh is not installed (ENOENT) and never calls gh again after that", async () => {
    let ghCalls = 0;
    const exec: ExecFn = async (command) => {
      if (command === "gh") ghCalls += 1;
      return { stdout: "", stderr: "", code: null };
    };
    const provider = new PRStatusProvider({ exec });
    expect(await provider.isAvailable()).toBe(false);
    expect(await provider.poll("/repo", "main")).toBeNull();
    expect(await provider.poll("/repo", "main")).toBeNull();
    expect(ghCalls).toBe(1); // one --version probe, never retried
  });

  it("resolves an open PR with passing checks", async () => {
    const exec = fixedExec({
      gh: (args) => {
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        return {
          stdout: JSON.stringify({
            number: 42,
            state: "OPEN",
            url: "https://github.com/acme/repo/pull/42",
            isDraft: false,
            statusCheckRollup: [
              { status: "COMPLETED", conclusion: "SUCCESS" },
              { state: "SUCCESS" },
            ],
          }),
          stderr: "",
          code: 0,
        };
      },
    });
    const provider = new PRStatusProvider({ exec });
    const snapshot = await provider.poll("/repo", "feature");
    expect(snapshot).toEqual({
      number: 42,
      state: "open",
      checks: "pass",
      url: "https://github.com/acme/repo/pull/42",
    });
  });

  it("maps a draft PR to state 'draft' even though gh reports state OPEN", async () => {
    const exec = fixedExec({
      gh: (args) => {
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        return {
          stdout: JSON.stringify({ number: 7, state: "OPEN", url: "u", isDraft: true, statusCheckRollup: [] }),
          stderr: "",
          code: 0,
        };
      },
    });
    const provider = new PRStatusProvider({ exec });
    const snapshot = await provider.poll("/repo", "feature");
    expect(snapshot?.state).toBe("draft");
    expect(snapshot?.checks).toBe("none");
  });

  it("maps merged and closed states", async () => {
    for (const [ghState, expected] of [
      ["MERGED", "merged"],
      ["CLOSED", "closed"],
    ] as const) {
      const exec = fixedExec({
        gh: (args) => {
          if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
          return {
            stdout: JSON.stringify({ number: 1, state: ghState, url: "u", statusCheckRollup: [] }),
            stderr: "",
            code: 0,
          };
        },
      });
      const provider = new PRStatusProvider({ exec });
      const snapshot = await provider.poll("/repo", "main");
      expect(snapshot?.state).toBe(expected);
    }
  });

  it("maps a failing check to 'fail' even when other checks passed", async () => {
    const exec = fixedExec({
      gh: (args) => {
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        return {
          stdout: JSON.stringify({
            number: 1,
            state: "OPEN",
            url: "u",
            statusCheckRollup: [
              { status: "COMPLETED", conclusion: "SUCCESS" },
              { status: "COMPLETED", conclusion: "FAILURE" },
            ],
          }),
          stderr: "",
          code: 0,
        };
      },
    });
    const provider = new PRStatusProvider({ exec });
    const snapshot = await provider.poll("/repo", "main");
    expect(snapshot?.checks).toBe("fail");
  });

  it("maps an in-progress check to 'pending'", async () => {
    const exec = fixedExec({
      gh: (args) => {
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        return {
          stdout: JSON.stringify({
            number: 1,
            state: "OPEN",
            url: "u",
            statusCheckRollup: [{ status: "IN_PROGRESS" }],
          }),
          stderr: "",
          code: 0,
        };
      },
    });
    const provider = new PRStatusProvider({ exec });
    const snapshot = await provider.poll("/repo", "main");
    expect(snapshot?.checks).toBe("pending");
  });

  it("returns null when there is no PR linked to the branch (gh exits non-zero)", async () => {
    const exec = fixedExec({
      gh: (args) => {
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        return { stdout: "", stderr: "no pull requests found", code: 1 };
      },
    });
    const provider = new PRStatusProvider({ exec });
    expect(await provider.poll("/repo", "main")).toBeNull();
  });

  it("returns null (not a throw) on malformed JSON", async () => {
    const exec = fixedExec({
      gh: (args) => {
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        return { stdout: "not json", stderr: "", code: 0 };
      },
    });
    const provider = new PRStatusProvider({ exec });
    await expect(provider.poll("/repo", "main")).resolves.toBeNull();
  });

  it("rate-limits repeat polls for the same repo root within minIntervalMs", async () => {
    let ghViewCalls = 0;
    let now = 0;
    const exec = fixedExec({
      gh: (args) => {
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        ghViewCalls += 1;
        return {
          stdout: JSON.stringify({ number: ghViewCalls, state: "OPEN", url: "u", statusCheckRollup: [] }),
          stderr: "",
          code: 0,
        };
      },
    });
    const provider = new PRStatusProvider({ exec, minIntervalMs: 1_000, clock: { now: () => now } });

    const first = await provider.poll("/repo", "main");
    expect(first?.number).toBe(1);
    now += 100; // well within the floor
    const second = await provider.poll("/repo", "main");
    expect(second).toEqual(first); // cached, no new gh call
    expect(ghViewCalls).toBe(1);

    now += 2_000; // past the floor
    const third = await provider.poll("/repo", "main");
    expect(third?.number).toBe(2);
    expect(ghViewCalls).toBe(2);
  });
});
