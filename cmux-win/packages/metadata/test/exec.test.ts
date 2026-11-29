import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { isExecSuccess, isSpawnFailure, nodeExec } from "../src/exec.js";

describe("nodeExec (real child_process.execFile)", () => {
  it("resolves stdout and code 0 on success", async () => {
    const result = await nodeExec("node", ["-e", "process.stdout.write('hello')"]);
    expect(result.stdout).toBe("hello");
    expect(isExecSuccess(result)).toBe(true);
    expect(isSpawnFailure(result)).toBe(false);
  });

  it("reports a non-zero numeric exit code", async () => {
    const result = await nodeExec("node", ["-e", "process.exit(3)"]);
    expect(result.code).toBe(3);
    expect(isExecSuccess(result)).toBe(false);
    expect(isSpawnFailure(result)).toBe(false);
  });

  it("reports code null (spawn failure) for a nonexistent executable", async () => {
    const result = await nodeExec("cwinmux-definitely-not-a-real-binary", []);
    expect(isSpawnFailure(result)).toBe(true);
  });

  it("respects cwd", async () => {
    const cwd = os.tmpdir();
    const result = await nodeExec("node", ["-e", "process.stdout.write(process.cwd())"], { cwd });
    expect(path.resolve(result.stdout.trim())).toBe(path.resolve(cwd));
  });
});
