import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitStatusProvider } from "../src/git.js";

const execFileAsync = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout;
}

async function initRepo(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await git(dir, ["init", "-q", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test User"]);
}

describe("GitStatusProvider (real temp git repos)", () => {
  let root: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "cwinmux-git-test-"));
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it("returns null outside of any git repository", async () => {
    const provider = new GitStatusProvider();
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "cwinmux-not-a-repo-"));
    try {
      expect(await provider.poll(outside)).toBeNull();
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("reports the branch name and a clean worktree after the first commit", async () => {
    const repo = path.join(root, "repo");
    await initRepo(repo);
    await fs.writeFile(path.join(repo, "f.txt"), "hello\n");
    await git(repo, ["add", "f.txt"]);
    await git(repo, ["commit", "-q", "-m", "init"]);

    const provider = new GitStatusProvider();
    const snapshot = await provider.poll(repo);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.branch).toBe("main");
    expect(snapshot?.detached).toBe(false);
    expect(snapshot?.dirty).toBe(false);
    expect(snapshot?.staged).toBe(0);
    expect(snapshot?.unstaged).toBe(0);
    expect(snapshot?.untracked).toBe(0);
    expect(snapshot?.upstream).toBeNull();
    expect(snapshot?.ahead).toBeNull();
    expect(snapshot?.behind).toBeNull();
    expect(snapshot?.isWorktree).toBe(false);
    expect(path.resolve(snapshot?.repoRoot ?? "")).toBe(path.resolve(repo));
  });

  it("distinguishes staged, unstaged, and untracked dirty state", async () => {
    const repo = path.join(root, "repo");
    await initRepo(repo);
    await fs.writeFile(path.join(repo, "tracked.txt"), "v1\n");
    await git(repo, ["add", "tracked.txt"]);
    await git(repo, ["commit", "-q", "-m", "init"]);

    // Unstaged modification.
    await fs.writeFile(path.join(repo, "tracked.txt"), "v2\n");
    // Staged new file.
    await fs.writeFile(path.join(repo, "staged.txt"), "new\n");
    await git(repo, ["add", "staged.txt"]);
    // Untracked file.
    await fs.writeFile(path.join(repo, "untracked.txt"), "new\n");

    const provider = new GitStatusProvider();
    const snapshot = await provider.poll(repo);
    expect(snapshot?.dirty).toBe(true);
    expect(snapshot?.staged).toBe(1);
    expect(snapshot?.unstaged).toBe(1);
    expect(snapshot?.untracked).toBe(1);
  });

  it("computes ahead/behind counts against a real upstream", async () => {
    const bareRemote = path.join(root, "remote.git");
    await fs.mkdir(bareRemote, { recursive: true });
    await execFileAsync("git", ["init", "-q", "--bare", "-b", "main", bareRemote]);

    const repo = path.join(root, "repo");
    await initRepo(repo);
    await fs.writeFile(path.join(repo, "f.txt"), "v1\n");
    await git(repo, ["add", "f.txt"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    await git(repo, ["remote", "add", "origin", bareRemote]);
    await git(repo, ["push", "-q", "origin", "main"]);
    await git(repo, ["branch", "--set-upstream-to=origin/main", "main"]);

    const provider = new GitStatusProvider();
    const clean = await provider.poll(repo);
    expect(clean?.upstream).toBe("origin/main");
    expect(clean?.ahead).toBe(0);
    expect(clean?.behind).toBe(0);

    // Ahead: commit locally without pushing.
    await fs.writeFile(path.join(repo, "f.txt"), "v2\n");
    await git(repo, ["commit", "-q", "-am", "local change"]);
    const ahead = await provider.poll(repo);
    expect(ahead?.ahead).toBe(1);
    expect(ahead?.behind).toBe(0);

    // Behind: another clone pushes a commit upstream that we haven't fetched.
    const otherClone = path.join(root, "other-clone");
    await execFileAsync("git", ["clone", "-q", bareRemote, otherClone]);
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: otherClone });
    await execFileAsync("git", ["config", "user.name", "Test User"], { cwd: otherClone });
    await fs.writeFile(path.join(otherClone, "other.txt"), "hi\n");
    await execFileAsync("git", ["add", "other.txt"], { cwd: otherClone });
    await execFileAsync("git", ["commit", "-q", "-m", "remote change"], { cwd: otherClone });
    await execFileAsync("git", ["push", "-q", "origin", "main"], { cwd: otherClone });
    await git(repo, ["fetch", "-q", "origin"]);

    const aheadAndBehind = await provider.poll(repo);
    expect(aheadAndBehind?.ahead).toBe(1);
    expect(aheadAndBehind?.behind).toBe(1);
  });

  it("reports a detached HEAD as the short SHA", async () => {
    const repo = path.join(root, "repo");
    await initRepo(repo);
    await fs.writeFile(path.join(repo, "f.txt"), "v1\n");
    await git(repo, ["add", "f.txt"]);
    await git(repo, ["commit", "-q", "-m", "init"]);
    const sha = (await git(repo, ["rev-parse", "HEAD"])).trim();
    await git(repo, ["checkout", "-q", "--detach", "HEAD"]);

    const provider = new GitStatusProvider();
    const snapshot = await provider.poll(repo);
    expect(snapshot?.detached).toBe(true);
    expect(sha.startsWith(snapshot?.branch ?? "\0")).toBe(true);
  });

  it("detects a linked worktree (git-dir differs from the common dir)", async () => {
    const repo = path.join(root, "repo");
    await initRepo(repo);
    await fs.writeFile(path.join(repo, "f.txt"), "v1\n");
    await git(repo, ["add", "f.txt"]);
    await git(repo, ["commit", "-q", "-m", "init"]);

    const worktreeDir = path.join(root, "wt");
    await git(repo, ["worktree", "add", worktreeDir, "-b", "feature", "-q"]);

    const provider = new GitStatusProvider();
    const mainSnapshot = await provider.poll(repo);
    expect(mainSnapshot?.isWorktree).toBe(false);

    const wtSnapshot = await provider.poll(worktreeDir);
    expect(wtSnapshot?.isWorktree).toBe(true);
    expect(wtSnapshot?.branch).toBe("feature");
    expect(path.resolve(wtSnapshot?.commonDir ?? "")).toBe(path.resolve(mainSnapshot?.gitDir ?? ""));
  });

  it("caches repo-root resolution and expires it after cacheTtlMs", async () => {
    const repo = path.join(root, "repo");
    await initRepo(repo);
    await fs.writeFile(path.join(repo, "f.txt"), "v1\n");
    await git(repo, ["add", "f.txt"]);
    await git(repo, ["commit", "-q", "-m", "init"]);

    let execCalls = 0;
    const { nodeExec } = await import("../src/exec.js");
    const countingExec: typeof nodeExec = (command, args, options) => {
      execCalls += 1;
      return nodeExec(command, args, options);
    };
    let now = 0;
    const provider = new GitStatusProvider({
      cacheTtlMs: 1_000,
      clock: { now: () => now },
      exec: countingExec,
    });

    const first = await provider.poll(repo);
    expect(first?.branch).toBe("main");
    const callsAfterFirst = execCalls;

    now += 500; // still within cacheTtlMs — repo-root rev-parse should be skipped.
    await provider.poll(repo);
    const callsAfterSecond = execCalls;
    expect(callsAfterSecond).toBeLessThan(callsAfterFirst * 2);

    now += 1_000; // past cacheTtlMs — repo root resolution should re-run (and still succeed).
    const third = await provider.poll(repo);
    expect(third?.repoRoot).toBe(first?.repoRoot);
  });
});
