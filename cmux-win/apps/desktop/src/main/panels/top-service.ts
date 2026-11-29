/**
 * TopService (M9) — the per-surface process snapshot behind the task-manager
 * panel and the `cmux-win top` CLI verb.
 *
 * It joins three sources: the SessionHost's surface→pid map (each surface's
 * shell root pid), the focused window's renderer snapshot (workspace/surface
 * topology + titles), and @cmux-win/proctop (walks the pid tree with CPU%/mem).
 * Linux samples /proc (real, e2e-able); Windows samples via an injected exec
 * (Get-CimInstance / tasklist parsers) — the same pure builder for both.
 *
 * Kill semantics mirror cmux's task manager: a whole SURFACE row tree-kills via
 * the SessionHost (taskkill /T /F on Windows), a single child PID is a plain
 * kill (SIGTERM then the OS reaps) with the usual self/pgroup guards.
 */
import { ipcMain } from "electron";
import { execSync } from "node:child_process";
import {
  CpuTracker,
  LinuxProcSource,
  WindowsProcSource,
  buildSurfaceTrees,
  type ProcSource,
} from "@cmux-win/proctop";
import { ok, err, type ControlServer, type ControlCallResult, type JsonObject } from "@cmux-win/control-protocol";
import type { SessionHost } from "../../../../../packages/pty/src/session-host";
import {
  Channels,
  type TopKillCommand,
  type TopProcess,
  type TopSnapshot,
  type TopSurface,
  type TopWorkspace,
} from "../../shared/ipc";
import type { RendererBridge } from "../control/renderer-bridge";
import type { BridgeSnapshot } from "../../shared/ipc";
import type { SurfaceProcTree } from "@cmux-win/proctop";

export class TopService {
  private readonly tracker = new CpuTracker();
  private readonly source: ProcSource;

  constructor(
    private readonly host: SessionHost,
    private readonly resolveBridge: () => RendererBridge | null,
  ) {
    this.source =
      process.platform === "win32"
        ? new WindowsProcSource({ exec: (cmd) => execSync(cmd, { encoding: "utf8", timeout: 8_000, windowsHide: true }) })
        : new LinuxProcSource();
  }

  registerIpc(): void {
    ipcMain.handle(Channels.topGet, () => this.snapshot());
    ipcMain.handle(Channels.topKill, (_e, cmd: TopKillCommand) => this.kill(cmd));
  }

  registerSocketMethods(server: ControlServer): void {
    server.register("system.top", async (): Promise<ControlCallResult> => {
      return ok((await this.snapshot()) as unknown as JsonObject);
    });
    server.register("system.kill", async (params): Promise<ControlCallResult> => {
      const cmd: TopKillCommand = {};
      if (typeof params["surface_id"] === "string") cmd.surfaceId = params["surface_id"];
      if (typeof params["pid"] === "number") cmd.pid = params["pid"];
      const result = await this.kill(cmd);
      return result.ok ? ok({ killed: true }) : err("invalid_params", "nothing to kill");
    });
  }

  /** Build a full snapshot for the focused window's workspaces. */
  async snapshot(): Promise<TopSnapshot> {
    const sampledAt = new Date().toISOString();
    let bridge: BridgeSnapshot | null = null;
    try {
      bridge = (await this.resolveBridge()?.snapshot()) ?? null;
    } catch {
      bridge = null;
    }
    const pidMap = this.host.pids();

    // Collect every surface's shell root pid across all workspaces.
    const roots: Array<{ surfaceId: string; rootPid: number | null }> = [];
    const surfaceMeta = new Map<string, { workspaceId: string; title: string; shell: string }>();
    if (bridge) {
      for (const ws of bridge.workspaces) {
        for (const s of ws.surfaces) {
          roots.push({ surfaceId: s.id, rootPid: pidMap.get(s.id) ?? null });
          surfaceMeta.set(s.id, {
            workspaceId: ws.id,
            title: s.title ?? s.shell,
            shell: s.shell,
          });
        }
      }
    } else {
      // No renderer (should not happen while a window is focused) — still report
      // whatever PTYs the host owns, ungrouped.
      for (const [surfaceId, pid] of pidMap) {
        roots.push({ surfaceId, rootPid: pid });
        surfaceMeta.set(surfaceId, { workspaceId: "?", title: surfaceId, shell: "?" });
      }
    }

    const trees = await buildSurfaceTrees({ roots, source: this.source, tracker: this.tracker });
    const treeBySurface = new Map<string, SurfaceProcTree>();
    for (const t of trees) treeBySurface.set(t.surfaceId, t);

    const workspaces: TopWorkspace[] = [];
    const byWorkspace = new Map<string, TopWorkspace>();
    let totalCpu = 0;
    let totalMem = 0;
    let totalCount = 0;

    for (const { surfaceId } of roots) {
      const meta = surfaceMeta.get(surfaceId)!;
      const tree = treeBySurface.get(surfaceId);
      const surface: TopSurface = {
        surfaceId,
        workspaceId: meta.workspaceId,
        title: meta.title,
        shell: meta.shell,
        rootPid: tree?.rootPid ?? null,
        cpuPercent: tree?.cpuPercent ?? 0,
        memoryBytes: tree?.memoryBytes ?? 0,
        processCount: tree?.processCount ?? 0,
        processes: (tree?.processes ?? []).map(toTopProcess),
      };
      totalCpu += surface.cpuPercent;
      totalMem += surface.memoryBytes;
      totalCount += surface.processCount;
      let wsRow = byWorkspace.get(meta.workspaceId);
      if (wsRow === undefined) {
        const title = bridge?.workspaces.find((w) => w.id === meta.workspaceId)?.title ?? meta.workspaceId;
        wsRow = { workspaceId: meta.workspaceId, title, surfaces: [] };
        byWorkspace.set(meta.workspaceId, wsRow);
        workspaces.push(wsRow);
      }
      wsRow.surfaces.push(surface);
    }

    return {
      sampledAt,
      workspaces,
      totals: {
        cpuPercent: Math.round(totalCpu * 10) / 10,
        memoryBytes: totalMem,
        processCount: totalCount,
      },
    };
  }

  private async kill(cmd: TopKillCommand): Promise<{ ok: boolean }> {
    if (cmd.surfaceId && this.host.has(cmd.surfaceId)) {
      // Tree-kill via the SessionHost (taskkill /T /F on Windows; SIGTERM tree
      // on posix) — the same path that closing a surface uses.
      try {
        await this.host.kill(cmd.surfaceId);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
    if (typeof cmd.pid === "number" && cmd.pid > 1 && cmd.pid !== process.pid) {
      try {
        process.kill(cmd.pid, "SIGTERM");
        return { ok: true };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }

  dispose(): void {
    ipcMain.removeHandler(Channels.topGet);
    ipcMain.removeHandler(Channels.topKill);
  }
}

function toTopProcess(p: import("@cmux-win/proctop").ProcNode): TopProcess {
  return {
    pid: p.pid,
    ppid: p.ppid,
    name: p.name,
    cpuPercent: p.cpuPercent,
    memoryBytes: p.memoryBytes,
    children: p.children.map(toTopProcess),
  };
}
