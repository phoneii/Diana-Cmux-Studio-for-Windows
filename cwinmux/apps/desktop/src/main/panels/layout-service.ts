/**
 * LayoutService (M9) — saved workspace layouts (cmux SavedLayoutStore, on
 * Windows). Captures a workspace's split tree + surface kinds/cwds (NOT
 * scrollback) via the renderer bridge and writes one file per layout to
 * `userData/layouts/<name>.json`; applying a layout builds a brand-NEW workspace
 * with that shape, spawning shells at the saved cwds (cmux openWorkspace(fromSavedLayout)
 * always creates a new workspace, never replaces the current).
 *
 * Divergence from cmux (noted): cmux stores all layouts in a single
 * `~/.config/cmux/layouts.json`; cmux-win uses per-name files under userData for
 * simpler enumeration. The captured layout node is structural (no live ids), so
 * it re-roots cleanly into a fresh workspace.
 *
 * Reachable from the palette (IPC `layout:*`) and the CLI (`cmux-win layout
 * save/open/list` → socket `layout.save/list/open/get/delete`), both funneled
 * through this one service so the two entrypoints share a mutation path.
 */
import { ipcMain } from "electron";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ok, err, type ControlServer, type ControlCallResult, type JsonObject } from "@cmux-win/control-protocol";
import { Channels, type LayoutMutationResult, type SavedLayoutInfo } from "../../shared/ipc";
import type { RendererBridge } from "../control/renderer-bridge";

/** A stored layout file. `layout` is the opaque portable node from the renderer. */
interface StoredLayout {
  name: string;
  description: string | null;
  surfaceCount: number;
  layout: unknown;
}

export class LayoutService {
  private readonly dir: string;

  constructor(
    userDataDir: string,
    private readonly resolveBridge: () => RendererBridge | null,
  ) {
    this.dir = join(userDataDir, "layouts");
  }

  registerIpc(): void {
    ipcMain.handle(Channels.layoutSave, (_e, name: string, workspaceId: string | null) =>
      this.save(name, workspaceId ?? undefined),
    );
    ipcMain.handle(Channels.layoutList, () => this.list());
    ipcMain.handle(Channels.layoutOpen, (_e, name: string) => this.open(name));
  }

  registerSocketMethods(server: ControlServer): void {
    server.register("layout.save", async (params): Promise<ControlCallResult> => {
      const name = str(params["name"]);
      if (name === undefined) return err("invalid_params", "layout.save requires name");
      const wsId = str(params["workspace_id"]);
      const overwrite = params["overwrite"] === true;
      if (!overwrite && this.exists(name)) {
        return err("already_exists", `A layout named '${name}' already exists`, { name });
      }
      const r = await this.save(name, wsId, str(params["description"]));
      return r.ok
        ? ok({ name: r.name ?? name, path: this.fileFor(name) })
        : err("internal_error", r.error ?? "save failed");
    });
    server.register(
      "layout.list",
      (): ControlCallResult => ok({ layouts: this.list() as unknown as JsonObject[] }),
    );
    server.register("layout.get", (params): ControlCallResult => {
      const name = str(params["name"]);
      if (name === undefined) return err("invalid_params", "layout.get requires name");
      const stored = this.read(name);
      return stored ? ok({ layout: stored as unknown as JsonObject }) : err("not_found", "No such layout", { name });
    });
    server.register("layout.open", async (params): Promise<ControlCallResult> => {
      const name = str(params["name"]);
      if (name === undefined) return err("invalid_params", "layout.open requires name");
      const r = await this.open(name);
      if (!r.ok) return err("not_found", r.error ?? "open failed", { name });
      return ok({ workspace_id: r.workspaceId ?? null, workspace_ref: r.workspaceId ?? null });
    });
    server.register("layout.delete", (params): ControlCallResult => {
      const name = str(params["name"]);
      if (name === undefined) return err("invalid_params", "layout.delete requires name");
      const deleted = this.delete(name);
      return deleted ? ok({ deleted: true }) : err("not_found", "No such layout", { name });
    });
  }

  // ── disk ──────────────────────────────────────────────────────────────────

  private fileFor(name: string): string {
    // Slugify to a filesystem-safe name but keep the display name inside.
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "layout";
    return join(this.dir, `${slug}.json`);
  }

  private read(name: string): StoredLayout | null {
    // Match by stored display name (case-insensitive), scanning the dir.
    try {
      for (const f of readdirSync(this.dir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const parsed = JSON.parse(readFileSync(join(this.dir, f), "utf8")) as StoredLayout;
          if (parsed && typeof parsed.name === "string" && parsed.name.trim().toLowerCase() === name.trim().toLowerCase()) {
            return parsed;
          }
        } catch {
          /* skip corrupt */
        }
      }
    } catch {
      /* dir absent */
    }
    return null;
  }

  private exists(name: string): boolean {
    return this.read(name) !== null;
  }

  // ── operations ──────────────────────────────────────────────────────────────

  async save(name: string, workspaceId?: string, description?: string): Promise<LayoutMutationResult> {
    const trimmed = name.trim();
    if (trimmed.length === 0) return { ok: false, error: "layout name is empty" };
    const bridge = this.resolveBridge();
    if (bridge === null) return { ok: false, error: "no focused window" };
    let captured: { name?: string; layout: unknown; surfaceCount?: number } | null;
    try {
      captured = (await bridge.call("workspace.captureLayout", workspaceId ? { workspaceId } : {})) as typeof captured;
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    if (captured === null || captured.layout === undefined) {
      return { ok: false, error: "workspace not found" };
    }
    const stored: StoredLayout = {
      name: trimmed,
      description: description ?? null,
      surfaceCount: typeof captured.surfaceCount === "number" ? captured.surfaceCount : 0,
      layout: captured.layout,
    };
    try {
      mkdirSync(this.dir, { recursive: true });
      const file = this.fileFor(trimmed);
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, JSON.stringify(stored, null, 2), "utf8");
      renameSync(tmp, file);
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    return { ok: true, name: trimmed };
  }

  list(): SavedLayoutInfo[] {
    const out: SavedLayoutInfo[] = [];
    let files: string[];
    try {
      files = readdirSync(this.dir);
    } catch {
      return out;
    }
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(this.dir, f), "utf8")) as StoredLayout;
        if (!parsed || typeof parsed.name !== "string") continue;
        out.push({
          name: parsed.name,
          description: parsed.description ?? null,
          paneCount: countPanes(parsed.layout),
          surfaceCount: parsed.surfaceCount ?? countPanes(parsed.layout),
        });
      } catch {
        /* skip corrupt */
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  async open(name: string): Promise<LayoutMutationResult> {
    const stored = this.read(name);
    if (stored === null) return { ok: false, error: `No layout named '${name}'` };
    const bridge = this.resolveBridge();
    if (bridge === null) return { ok: false, error: "no focused window" };
    try {
      const result = (await bridge.call("workspace.applyLayout", { layout: stored.layout })) as
        | { workspaceId: string }
        | null;
      if (result === null) return { ok: false, error: "apply failed" };
      return { ok: true, name: stored.name, workspaceId: result.workspaceId };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  delete(name: string): boolean {
    const stored = this.read(name);
    if (stored === null) return false;
    try {
      rmSync(this.fileFor(stored.name));
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    ipcMain.removeHandler(Channels.layoutSave);
    ipcMain.removeHandler(Channels.layoutList);
    ipcMain.removeHandler(Channels.layoutOpen);
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

/** Count leaf panes in a portable layout node. */
function countPanes(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  const n = node as { type?: string; first?: unknown; second?: unknown };
  if (n.type === "leaf") return 1;
  if (n.type === "split") return countPanes(n.first) + countPanes(n.second);
  return 0;
}
