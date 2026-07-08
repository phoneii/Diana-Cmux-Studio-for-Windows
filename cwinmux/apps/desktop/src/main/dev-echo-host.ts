/**
 * DevEchoHost — a standalone SessionHost that fakes a shell.
 *
 * Used when the real @cmux-win/pty implementation isn't importable yet (it is
 * built by a parallel workstream). It lets the whole app run end-to-end on any
 * platform: it locally echoes typed input and prints a `[dev-echo]` prompt on
 * Enter, so the keystroke -> IPC -> host.write -> onData round trip is exercised
 * exactly like the real host, just without a process behind it.
 */
import type {
  SessionEvents,
  SessionHost,
  SessionSnapshot,
  SpawnSpec,
  SurfaceId,
} from "../../../../packages/pty/src/session-host";

const RESET = "\x1b[0m";
const PROMPT = `\x1b[32m[dev-echo]${RESET} $ `;

interface FakeSurface {
  pid: number;
  spec: SpawnSpec;
}

export class DevEchoHost implements SessionHost {
  private readonly surfaces = new Map<SurfaceId, FakeSurface>();
  private nextPid = 40000;

  constructor(private readonly events: SessionEvents) {}

  async spawn(spec: SpawnSpec): Promise<{ pid: number }> {
    const pid = this.nextPid++;
    this.surfaces.set(spec.surfaceId, { pid, spec });
    // Greet asynchronously so the renderer has attached before first output.
    queueMicrotask(() => {
      if (!this.surfaces.has(spec.surfaceId)) return;
      this.events.onData(
        spec.surfaceId,
        `\x1b[90mcwinmux dev-echo host — no PTY backend loaded (${spec.shell}).${RESET}\r\n` +
          `\x1b[90mType and press Enter; input is echoed back.${RESET}\r\n\r\n` +
          PROMPT,
      );
    });
    return { pid };
  }

  write(surfaceId: SurfaceId, data: string): void {
    if (!this.surfaces.has(surfaceId)) return;
    // Local echo: terminals send \r on Enter; render it as a real newline.
    this.events.onData(surfaceId, data.replace(/\r/g, "\r\n"));
    if (data.includes("\r")) {
      this.events.onData(surfaceId, PROMPT);
    }
  }

  resize(): void {
    // No real PTY to resize.
  }

  async kill(surfaceId: SurfaceId): Promise<void> {
    if (this.surfaces.delete(surfaceId)) {
      this.events.onExit(surfaceId, 0);
    }
  }

  has(surfaceId: SurfaceId): boolean {
    return this.surfaces.has(surfaceId);
  }

  pids(): Map<SurfaceId, number> {
    const out = new Map<SurfaceId, number>();
    for (const [id, s] of this.surfaces) out.set(id, s.pid);
    return out;
  }

  snapshot(surfaceId: SurfaceId): SessionSnapshot | undefined {
    const s = this.surfaces.get(surfaceId);
    if (!s) return undefined;
    const snap: SessionSnapshot = { surfaceId, shell: s.spec.shell };
    if (s.spec.distro !== undefined) snap.distro = s.spec.distro;
    if (s.spec.cwd !== undefined) snap.cwd = s.spec.cwd;
    return snap;
  }

  async dispose(): Promise<void> {
    this.surfaces.clear();
  }
}
