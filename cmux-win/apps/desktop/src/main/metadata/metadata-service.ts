/**
 * MetadataService — the main-process owner of the sidebar metadata pipeline
 * (@cmux-win/metadata's MetadataHub). cmux surfaces git branch/dirty/ahead-behind,
 * a PR chip, and listening ports on each workspace's sidebar row; this service
 * composes those providers behind the hub's single timer wheel and pushes a
 * throttled snapshot to the renderer per workspace.
 *
 * Scoping (see packages/metadata/WIRING.md §2): upstream cmux scopes git/PR/port
 * polling per terminal surface, using the surface's process as the scan root.
 * cmux-win subscribes ONE hub subscription per workspace, keyed to that
 * workspace's *primary* surface — the first surface spawned into it (its
 * focused/first pane). Git/ports track that surface's cwd + pid; PR follows the
 * branch the git provider resolves. When the primary surface exits, the service
 * re-points the subscription at any surviving surface of the same workspace, and
 * unsubscribes only when the workspace has no surfaces left.
 *
 * cwd feeding (WIRING.md §3): PTY output is tapped read-only in the terminal IPC
 * and forwarded to `ingest()` for the primary surface only, so OSC 7 / OSC 9;9
 * hints reach the hub's CwdTracker. On Linux/WSL the hub's own `/proc` fallback
 * poll also tracks cwd; on native Windows the OSC 7 shell-integration emission
 * (packages/shell-integration) is the authoritative signal.
 *
 * Perf: the hub already diffs + throttles per subscription (200ms) and only
 * shells out for providers that are due; this service just relays each emitted
 * snapshot to the renderer keyed by workspaceId. No polling loops live here.
 */
// (window handles removed in M8: MetadataService broadcasts via a callback)
import {
  MetadataHub,
  GitStatusProvider,
  PRStatusProvider,
  PortScanner,
  CwdTracker,
  type MetadataSnapshot,
} from "@cmux-win/metadata";
import { Channels } from "../../shared/ipc";

interface SurfaceInfo {
  workspaceId: string;
  pid: number;
  cwd: string;
}

export class MetadataService {
  private readonly hub: MetadataHub;
  /** surfaceId -> its workspace + spawn pid/cwd (drives re-pointing on exit). */
  private readonly surfaces = new Map<string, SurfaceInfo>();
  /** workspaceId -> the surface currently driving its subscription. */
  private readonly primary = new Map<string, string>();
  /** workspaceId -> latest merged snapshot (served to late-mounting renderers). */
  private readonly latest = new Map<string, MetadataSnapshot>();

  constructor(private readonly broadcast: (channel: string, payload: unknown) => void) {
    this.hub = new MetadataHub({
      git: new GitStatusProvider(),
      pr: new PRStatusProvider(),
      ports: new PortScanner(),
      cwdTracker: new CwdTracker(),
    });
  }

  private send(update: { workspaceId: string; snapshot: MetadataSnapshot }): void {
    // M8 multi-window: broadcast; each renderer keys by its own workspace ids
    // (disjoint per window) and ignores updates for workspaces it doesn't own.
    this.broadcast(Channels.metadataUpdate, update);
  }

  /** Called when a surface's PTY resolves a pid (spawn success). */
  onSpawn(surfaceId: string, workspaceId: string | undefined, pid: number, cwd: string): void {
    if (!workspaceId) return;
    const info: SurfaceInfo = { workspaceId, pid, cwd };
    this.surfaces.set(surfaceId, info);

    const currentPrimary = this.primary.get(workspaceId);
    if (currentPrimary === undefined || !this.surfaces.has(currentPrimary)) {
      // First surface of this workspace (or the primary is gone): (re)subscribe.
      this.primary.set(workspaceId, surfaceId);
      this.hub.subscribe(workspaceId, { cwd, rootPid: pid }, (snapshot) => {
        this.latest.set(workspaceId, snapshot);
        this.send({ workspaceId, snapshot });
      });
    }
  }

  /** Read-only PTY output tap: feed OSC 7 / 9;9 cwd hints for the primary pane. */
  ingest(surfaceId: string, chunk: string): void {
    const info = this.surfaces.get(surfaceId);
    if (!info) return;
    if (this.primary.get(info.workspaceId) !== surfaceId) return;
    this.hub.ingest(info.workspaceId, chunk);
  }

  /** Called when a surface's PTY exits / the surface is disposed. */
  onExit(surfaceId: string): void {
    const info = this.surfaces.get(surfaceId);
    if (!info) return;
    this.surfaces.delete(surfaceId);
    const { workspaceId } = info;
    if (this.primary.get(workspaceId) !== surfaceId) return;

    // The primary died — re-point at any surviving surface of this workspace.
    let next: { id: string; info: SurfaceInfo } | null = null;
    for (const [sid, s] of this.surfaces) {
      if (s.workspaceId === workspaceId) {
        next = { id: sid, info: s };
        break;
      }
    }
    if (next) {
      this.primary.set(workspaceId, next.id);
      // Re-point the existing subscription (kicks a git relocate + port rescan).
      this.hub.update(workspaceId, { cwd: next.info.cwd, rootPid: next.info.pid });
    } else {
      this.primary.delete(workspaceId);
      this.latest.delete(workspaceId);
      this.hub.unsubscribe(workspaceId);
    }
  }

  /** Metadata snapshot for every tracked workspace (for a late-mount fetch). */
  all(): Record<string, MetadataSnapshot> {
    const out: Record<string, MetadataSnapshot> = {};
    for (const [id, snap] of this.latest) out[id] = snap;
    return out;
  }

  /** Most-current real cwd known for a workspace (used for restore respawn). */
  cwdForWorkspace(workspaceId: string): string | undefined {
    return this.latest.get(workspaceId)?.cwd;
  }

  dispose(): void {
    this.hub.disposeAll();
    this.surfaces.clear();
    this.primary.clear();
    this.latest.clear();
  }
}
