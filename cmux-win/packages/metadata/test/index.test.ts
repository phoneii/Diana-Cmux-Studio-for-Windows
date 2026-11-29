import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { Clock, TimerHandle } from "../src/clock.js";
import { CwdTracker } from "../src/cwd.js";
import { GitStatusProvider } from "../src/git.js";
import { MetadataHub, type MetadataSnapshot } from "../src/index.js";
import { PortScanner } from "../src/ports.js";
import { PRStatusProvider } from "../src/pr.js";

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
  await fs.writeFile(path.join(dir, "f.txt"), "hello\n");
  await git(dir, ["add", "f.txt"]);
  await git(dir, ["commit", "-q", "-m", "init"]);
}

/**
 * A `Clock` whose `now()` is test-controlled and whose `setTimeout` never
 * actually fires the callback (a real but far-future, unref'd timer stands in
 * for it) — this disables `MetadataHub`'s automatic timer wheel entirely so
 * tests drive every poll deterministically via `hub.forceTick()` instead of
 * racing real wall-clock timers.
 */
function testClock(): { clock: Clock; advance: (ms: number) => void } {
  let now = 0;
  const clock: Clock = {
    now: () => now,
    setTimeout: (): TimerHandle => {
      const handle = setTimeout(() => {}, 24 * 60 * 60 * 1000);
      handle.unref();
      return handle;
    },
    clearTimeout: (handle) => clearTimeout(handle),
  };
  return { clock, advance: (ms) => (now += ms) };
}

describe("MetadataHub", () => {
  let root: string;
  const servers: net.Server[] = [];

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
  });

  async function tempRepo(name: string): Promise<string> {
    root ??= await fs.mkdtemp(path.join(os.tmpdir(), "cwinmux-hub-test-"));
    const dir = path.join(root, name);
    await initRepo(dir);
    return dir;
  }

  it.skipIf(process.platform !== "linux")("emits a diffed snapshot with real git + real port data, and skips emitting when nothing changed", async () => {
    const repo = await tempRepo("repo-a");
    const server = net.createServer();
    servers.push(server);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (typeof address === "string" || address === null) throw new Error("expected AddressInfo");

    const { clock, advance } = testClock();
    const hub = new MetadataHub({
      git: new GitStatusProvider({ clock }),
      ports: new PortScanner({ platform: "linux" }),
      clock,
      gitIntervalMs: 1_000,
      portsIntervalMs: 1_000,
      emitThrottleMs: 0,
    });

    const snapshots: MetadataSnapshot[] = [];
    hub.subscribe("ws-1", { cwd: repo, rootPid: process.pid }, (snap) => snapshots.push(snap));

    await hub.forceTick();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.git?.branch).toBe("main");
    expect(snapshots[0]?.git?.dirty).toBe(false);
    expect(snapshots[0]?.ports).toContain(address.port);

    // Advance past both providers' intervals and tick again with nothing
    // changed on disk: providers re-poll, but the merged snapshot is
    // structurally identical, so no second emit should fire.
    advance(1_500);
    await hub.forceTick();
    expect(snapshots).toHaveLength(1);

    // Now actually change the repo — this time a new snapshot must be emitted.
    await fs.writeFile(path.join(repo, "untracked.txt"), "new\n");
    advance(1_500);
    await hub.forceTick();
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]?.git?.dirty).toBe(true);
    expect(snapshots[1]?.git?.untracked).toBe(1);

    hub.disposeAll();
  });

  it("unsubscribe() stops further emissions", async () => {
    const repo = await tempRepo("repo-b");
    const { clock, advance } = testClock();
    const hub = new MetadataHub({
      git: new GitStatusProvider({ clock }),
      clock,
      gitIntervalMs: 1_000,
      emitThrottleMs: 0,
    });

    const snapshots: MetadataSnapshot[] = [];
    hub.subscribe("ws-1", { cwd: repo, rootPid: process.pid }, (snap) => snapshots.push(snap));
    await hub.forceTick();
    expect(snapshots).toHaveLength(1);

    hub.unsubscribe("ws-1");
    await fs.writeFile(path.join(repo, "untracked.txt"), "new\n");
    advance(2_000);
    await hub.forceTick();
    expect(snapshots).toHaveLength(1); // still just the one from before unsubscribe

    hub.disposeAll();
  });

  it("disposeAll() clears every subscription", async () => {
    const repoA = await tempRepo("repo-c1");
    const repoB = await tempRepo("repo-c2");
    const { clock } = testClock();
    const hub = new MetadataHub({ git: new GitStatusProvider({ clock }), clock, emitThrottleMs: 0 });

    const seenA: MetadataSnapshot[] = [];
    const seenB: MetadataSnapshot[] = [];
    hub.subscribe("a", { cwd: repoA, rootPid: process.pid }, (s) => seenA.push(s));
    hub.subscribe("b", { cwd: repoB, rootPid: process.pid }, (s) => seenB.push(s));
    await hub.forceTick();
    expect(seenA).toHaveLength(1);
    expect(seenB).toHaveLength(1);

    hub.disposeAll();
    await hub.forceTick(); // no-op: no subscriptions left
    expect(seenA).toHaveLength(1);
    expect(seenB).toHaveLength(1);
  });

  it("ingest() (OSC 7 cwd hint) relocates git to the new cwd and kicks a port re-scan", async () => {
    const repoA = await tempRepo("repo-d1");
    const repoB = await tempRepo("repo-d2");
    await git(repoB, ["checkout", "-q", "-b", "feature"]);

    const { clock } = testClock();
    const hub = new MetadataHub({
      git: new GitStatusProvider({ clock }),
      cwdTracker: new CwdTracker(),
      clock,
      emitThrottleMs: 0,
    });

    const snapshots: MetadataSnapshot[] = [];
    hub.subscribe("ws", { cwd: repoA, rootPid: process.pid }, (snap) => snapshots.push(snap));
    await hub.forceTick();
    expect(snapshots[0]?.git?.branch).toBe("main");

    hub.ingest("ws", `\x1b]7;${pathToFileURL(repoB).href}\x07`);
    await hub.forceTick();
    const latest = snapshots[snapshots.length - 1];
    expect(path.resolve(latest?.cwd ?? "")).toBe(path.resolve(repoB));
    expect(latest?.git?.branch).toBe("feature");

    hub.disposeAll();
  });

  it("re-polls PR status immediately when the git branch changes (not just on the PR cadence)", async () => {
    const repo = await tempRepo("repo-e");

    let ghViewCalls = 0;
    const pr = new PRStatusProvider({
      minIntervalMs: 0,
      exec: async (command, args) => {
        if (command !== "gh") return { stdout: "", stderr: "", code: null };
        if (args[0] === "--version") return { stdout: "gh version 2.0.0", stderr: "", code: 0 };
        ghViewCalls += 1;
        return {
          stdout: JSON.stringify({ number: ghViewCalls, state: "OPEN", url: "u", statusCheckRollup: [] }),
          stderr: "",
          code: 0,
        };
      },
    });

    const { clock, advance } = testClock();
    const hub = new MetadataHub({
      git: new GitStatusProvider({ clock }),
      pr,
      clock,
      gitIntervalMs: 1_000,
      prIntervalMs: 60_000, // deliberately long — the branch-change fast path must bypass this
      emitThrottleMs: 0,
    });

    const snapshots: MetadataSnapshot[] = [];
    hub.subscribe("ws", { cwd: repo, rootPid: process.pid }, (snap) => snapshots.push(snap));
    await hub.forceTick();
    expect(ghViewCalls).toBe(1);
    expect(snapshots[0]?.pr?.number).toBe(1);

    await git(repo, ["checkout", "-q", "-b", "feature"]);
    advance(1_500); // past gitIntervalMs so git re-polls and notices the branch change
    await hub.forceTick();
    expect(ghViewCalls).toBe(2);
    expect(snapshots[snapshots.length - 1]?.pr?.number).toBe(2);

    hub.disposeAll();
  });
});
