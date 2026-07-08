/**
 * InProcessSessionHost — PTYs live in the calling (Electron main) process.
 *
 * Portions adapted from wmux (https://github.com/amirlehmam/wmux), MIT License,
 * Copyright (c) amirlehmam. See THIRD_PARTY_NOTICES.md.
 *
 * This is the node-pty-touching wiring layer. All non-trivial policy lives in
 * the pure, unit-tested modules under ./lib (chunker, da1, resize-guard,
 * wslenv, args, identity); this file connects them to a real node-pty PTY and
 * implements the SessionHost contract.
 *
 * Win32 uses ConPTY via node-pty with the bundled conpty.dll and an inbox
 * fallback; POSIX uses node-pty's forkpty path for the Linux/mac dev loop.
 *
 * PTY module loading is lazy with a fallback chain: official node-pty first
 * (ships win32/darwin prebuilds in its tarball), then @lydell/node-pty (ships
 * linux prebuilds as optionalDependencies) — so the Linux dev/e2e loop gets a
 * real PTY without a C++ toolchain. On Windows the official module always
 * wins; @lydell is a devDependency and never packaged.
 */

import type * as pty from "node-pty";
import * as path from "path";
import { spawn as spawnChild } from "child_process";

type PtyModule = typeof import("node-pty");

let ptyModulePromise: Promise<PtyModule> | undefined;

export function loadPtyModule(): Promise<PtyModule> {
  ptyModulePromise ??= import("node-pty").catch(
    () => import("@lydell/node-pty") as Promise<PtyModule>,
  );
  return ptyModulePromise;
}

import type {
  SessionEvents,
  SessionHost,
  SessionSnapshot,
  ShellKind,
  SpawnSpec,
  SurfaceId,
} from "./session-host.js";

import { SerialWriter } from "./lib/chunker.js";
import { DA1_REPLY, isDa1Query } from "./lib/da1.js";
import { isNoOpResize } from "./lib/resize-guard.js";
import { buildWslEnv } from "./lib/wslenv.js";
import { buildDefaultArgs, isPosixPath } from "./lib/args.js";
import { buildSpawnEnv, cleanProcessEnv } from "./lib/identity.js";

/** Default Win32 executable for each shell kind. */
const WIN32_SHELL_FILES: Record<ShellKind, string> = {
  pwsh: "pwsh.exe",
  powershell: "powershell.exe",
  cmd: "cmd.exe",
  "git-bash": "bash.exe",
  wsl: "wsl.exe",
  posix: "cmd.exe", // posix kind requested on win32 is nonsensical; fail safe
};

interface Session {
  pty: pty.IPty;
  writer: SerialWriter;
  alive: boolean;
  pid: number;
  cols: number;
  rows: number;
  // Snapshot bookkeeping (scrollback is captured renderer-side, not here).
  shell: ShellKind;
  distro?: string;
  cwd?: string;
}

interface ResolvedSpawn {
  file: string;
  args: string[];
  cwd: string | undefined;
}

export class InProcessSessionHost implements SessionHost {
  private readonly sessions = new Map<SurfaceId, Session>();

  constructor(private readonly events: SessionEvents) {}

  async spawn(spec: SpawnSpec): Promise<{ pid: number }> {
    // Idempotent per surfaceId. React StrictMode (dev) double-mounts the
    // terminal component and the renderer's has()-check is async, so spawn()
    // can fire twice for one surface before the first registers. Reuse the live
    // PTY instead of spawning a second process under the same id (which would
    // double every keystroke and orphan the first).
    const existing = this.sessions.get(spec.surfaceId);
    if (existing && existing.alive) {
      return { pid: existing.pid };
    }

    const env = buildSpawnEnv(cleanProcessEnv(), spec.env, spec.surfaceId);
    const resolved =
      process.platform === "win32"
        ? this.buildWin32Spawn(spec, env)
        : this.buildPosixSpawn(spec);

    const ptyModule = await loadPtyModule();
    const ptyProcess = this.spawnPty(ptyModule, resolved, env, spec);

    const session: Session = {
      pty: ptyProcess,
      writer: new SerialWriter(
        (data) => {
          try {
            ptyProcess.write(data);
          } catch {
            // PTY disposed between enqueue and write — drop silently.
          }
        },
        () => session.alive,
      ),
      alive: true,
      pid: ptyProcess.pid,
      cols: spec.cols,
      rows: spec.rows,
      shell: spec.shell,
      distro: spec.distro,
      cwd: spec.cwd,
    };

    ptyProcess.onData((data) => {
      // Answer DA1 probes in-process so the prompt never stalls or leaks the
      // reply (see lib/da1.ts). Reply is injected onto the PTY's own input;
      // output is forwarded to listeners unchanged.
      if (session.alive && isDa1Query(data)) {
        try {
          ptyProcess.write(DA1_REPLY);
        } catch {
          // PTY disposed between events.
        }
      }
      this.events.onData(spec.surfaceId, data);
    });

    ptyProcess.onExit(({ exitCode, signal }) => {
      session.alive = false; // stops any in-flight chunked write
      this.sessions.delete(spec.surfaceId);
      this.events.onExit(spec.surfaceId, exitCode, signal);
    });

    this.sessions.set(spec.surfaceId, session);
    return { pid: session.pid };
  }

  write(surfaceId: SurfaceId, data: string): void {
    const session = this.sessions.get(surfaceId);
    if (!session || !session.alive) return;
    session.writer.enqueue(data);
  }

  resize(surfaceId: SurfaceId, cols: number, rows: number): void {
    const session = this.sessions.get(surfaceId);
    if (!session) return;
    // Drop no-op resizes: a same-size resize still makes the shell redraw its
    // prompt (a doubled-prompt cause). Only forward genuine size changes.
    if (isNoOpResize({ cols: session.cols, rows: session.rows }, { cols, rows })) {
      return;
    }
    session.cols = cols;
    session.rows = rows;
    try {
      session.pty.resize(cols, rows);
    } catch {
      // PTY may have exited between get() and resize().
    }
  }

  async kill(surfaceId: SurfaceId): Promise<void> {
    const session = this.sessions.get(surfaceId);
    if (!session) return;

    session.alive = false; // signals any in-flight chunked write to stop
    const pid = session.pid;

    if (process.platform === "win32") {
      this.treeKillWin32(pid);
    } else {
      this.treeKillPosix(pid);
    }

    try {
      session.pty.kill();
    } catch {
      // Process may already be dead.
    }
    this.sessions.delete(surfaceId);
  }

  has(surfaceId: SurfaceId): boolean {
    return this.sessions.has(surfaceId);
  }

  pids(): Map<SurfaceId, number> {
    const out = new Map<SurfaceId, number>();
    for (const [id, s] of this.sessions) out.set(id, s.pid);
    return out;
  }

  snapshot(surfaceId: SurfaceId): SessionSnapshot | undefined {
    const s = this.sessions.get(surfaceId);
    if (!s) return undefined;
    return {
      surfaceId,
      shell: s.shell,
      distro: s.distro,
      cwd: s.cwd,
      // scrollback is captured by the renderer's xterm serialize addon and
      // merged in by the caller; the host cannot see it.
    };
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((id) => this.kill(id)));
  }

  // ── Spawn builders ────────────────────────────────────────────────────────

  private buildWin32Spawn(spec: SpawnSpec, env: Record<string, string>): ResolvedSpawn {
    let file: string;
    let args: string[];

    if (spec.command) {
      file = spec.command.file;
      args = spec.command.args;
    } else {
      file = WIN32_SHELL_FILES[spec.shell] ?? "cmd.exe";
      const posixCwd = spec.cwd && isPosixPath(spec.cwd) ? spec.cwd : undefined;
      args = buildDefaultArgs(spec.shell, { distro: spec.distro, posixCwd });
    }

    if (spec.shell === "wsl") {
      // Propagate identity vars into the distro; without WSLENV, WSL strips
      // every Windows env var so the in-WSL CLI/agent hooks can't reach us.
      env.CWINMUX_INTEGRATION = "1";
      env.WSLENV = buildWslEnv(env.WSLENV);
    }

    // A restored POSIX/WSL cwd is never a valid Win32 process cwd (spawn error
    // 267). Fall back to a real Windows dir; WSL still opens the POSIX path via
    // `--cd` (see buildWslArgs).
    const cwd =
      spec.cwd && isPosixPath(spec.cwd) ? process.env.USERPROFILE || "C:\\" : spec.cwd;

    return { file, args, cwd };
  }

  private buildPosixSpawn(spec: SpawnSpec): ResolvedSpawn {
    let file: string;
    let args: string[];

    if (spec.command) {
      file = spec.command.file;
      args = spec.command.args;
    } else {
      file = process.env.SHELL || "/bin/bash";
      args = buildDefaultArgs("posix");
    }

    return { file, args, cwd: spec.cwd };
  }

  private spawnPty(
    ptyModule: PtyModule,
    resolved: ResolvedSpawn,
    env: Record<string, string>,
    spec: SpawnSpec,
  ): pty.IPty {
    const baseOptions = {
      name: "xterm-256color",
      cols: spec.cols,
      rows: spec.rows,
      cwd: resolved.cwd,
      env,
    };

    if (process.platform !== "win32") {
      return ptyModule.spawn(resolved.file, resolved.args, baseOptions);
    }

    // Win32: prefer node-pty's bundled modern conpty.dll — the OS-inbox ConPTY
    // garbles fast TUI repaints. Catch-and-retry with the inbox ConPTY if the
    // bundled DLL can't be loaded (e.g. missing prebuilds/win32-x64/conpty/).
    const winOptions: pty.IWindowsPtyForkOptions = {
      ...baseOptions,
      useConpty: true,
      useConptyDll: true,
    };
    try {
      return ptyModule.spawn(resolved.file, resolved.args, winOptions);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(
        "[cmux-win] spawn with bundled conpty.dll failed, retrying with inbox ConPTY:",
        err,
      );
      return ptyModule.spawn(resolved.file, resolved.args, {
        ...winOptions,
        useConptyDll: false,
      });
    }
  }

  // ── Tree kill ─────────────────────────────────────────────────────────────

  private treeKillWin32(pid: number): void {
    if (typeof pid !== "number" || pid <= 0) return;
    // Tree-kill the shell's whole subtree BEFORE closing the pseudoconsole
    // (issue #65). With useConptyDll:true, node-pty's DLL kill path only calls
    // ClosePseudoConsole — it terminates the attached wrapper shell but NOT
    // grandchildren that don't share the console lifetime (e.g. an agent's
    // persistent backend), which then orphan. `taskkill /T /F` force-kills the
    // whole tree while it's still intact. Resolve taskkill by absolute path
    // from %SystemRoot%\System32, not PATH (PATH could be shadowed). Spawned
    // detached + unref'd so it's non-blocking and survives app-quit reaping.
    try {
      const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
      const taskkillPath = path.join(systemRoot, "System32", "taskkill.exe");
      const killer = spawnChild(taskkillPath, ["/PID", String(pid), "/T", "/F"], {
        windowsHide: true,
        detached: true,
        stdio: "ignore",
      });
      killer.on("error", () => {
        /* taskkill missing / already gone — pty.kill() is the fallback */
      });
      killer.unref();
    } catch {
      // spawn failed — fall back to pty.kill() by the caller.
    }
  }

  private treeKillPosix(pid: number): void {
    if (typeof pid !== "number" || pid <= 0) return;
    // node-pty's forkpty child is a session/group leader, so its pgid == pid.
    // Signal the whole process group best-effort: SIGHUP first (clean), then
    // SIGKILL shortly after for anything that ignored the hangup. Both are
    // wrapped — the group may already be gone.
    try {
      process.kill(-pid, "SIGHUP");
    } catch {
      /* group already gone */
    }
    const sigkill = setTimeout(() => {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        /* group already gone */
      }
    }, 250);
    sigkill.unref();
  }
}
