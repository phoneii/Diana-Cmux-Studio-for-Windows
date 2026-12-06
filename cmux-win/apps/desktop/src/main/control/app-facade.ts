/**
 * DesktopAppFacade — the app's real `AppFacade` (the seam
 * @cmux-win/control-protocol's server dispatches into).
 *
 * Wire shapes mirror upstream cmux payloads (field names cited in the
 * package's PROTOCOL-NOTES.md / InMemoryFacade). One deliberate divergence:
 * cmux-win's model ids ARE the store's stable `workspace:<n>` / `surface:<n>`
 * ids, so `id` and `ref` carry the same value — clients that use either form
 * (refs, per the task contract) resolve identically, and there is no separate
 * UUID space to leak.
 *
 * Reads/mutations of layout go through the RendererBridge (the store is the
 * single mutation path); terminal writes go straight to the SessionHost in
 * this process (the PTY owner) after the target surface is validated against
 * the renderer snapshot.
 */
import { randomUUID } from "node:crypto";
import {
  HandleRegistry,
  err,
  ok,
  planFromParams,
  reorderPayload,
  type AppFacade,
  type FacadeResult,
} from "@cmux-win/control-protocol";
import type { ControlCallResult, JsonObject, JsonValue } from "@cmux-win/control-protocol";
import type { SessionHost } from "../../../../../packages/pty/src/session-host";
import type {
  BridgeSnapshot,
  BridgeSurfaceRow,
  BridgeWorkspaceRow,
} from "../../shared/ipc";
import type { RendererBridge } from "./renderer-bridge";
import type { SubmitResult } from "./ai-send";

/** Delivers `send --submit` messages (see ai-send.ts). */
export interface AiSubmitter {
  submit(surfaceId: string, text: string): Promise<SubmitResult>;
}

const APP_VERSION = "0.1.0";
const REF_RE = /^(workspace|surface):\d+$/;

/** How long terminal.send waits for a just-created surface's PTY to spawn. */
const SEND_SPAWN_WAIT_MS = 3_000;
const SEND_SPAWN_POLL_MS = 100;

function stringParam(params: JsonObject, key: string): string | undefined {
  const value = params[key];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class DesktopAppFacade implements AppFacade {
  private readonly handles = new HandleRegistry();
  private readonly fallbackWindowId: string = randomUUID().toUpperCase();

  /**
   * M8 multi-window: the facade targets the FOCUSED window. `resolveBridge`
   * returns that window's control bridge (snapshot/ops), and `resolveWindowId`
   * its stable id (for `window_id` in responses / `system.identify`). Both fall
   * back gracefully when no window is focused yet.
   */
  constructor(
    private readonly resolveBridge: () => RendererBridge | null,
    private readonly host: SessionHost,
    private readonly resolveWindowId: () => string | null = () => null,
    private readonly submitter: AiSubmitter | null = null,
  ) {}

  /** The focused window's bridge (throws only when there is truly none). */
  private get bridge(): RendererBridge {
    const b = this.resolveBridge();
    if (b === null) throw new Error("No focused window");
    return b;
  }

  private get windowId(): string {
    return this.resolveWindowId() ?? this.fallbackWindowId;
  }

  private windowRefs(): { window_id: JsonValue; window_ref: JsonValue } {
    const id = this.windowId;
    return {
      window_id: id,
      window_ref: this.handles.ensureRef("window", id),
    };
  }

  /** Normalizes a workspace/surface handle param: store refs pass through. */
  private normalizeRef(raw: string | undefined): string | undefined {
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    if (REF_RE.test(trimmed)) return trimmed;
    return undefined; // no UUID space in cwinmux; unknown forms don't resolve
  }

  private workspaceRow(ws: BridgeWorkspaceRow): JsonObject {
    return {
      id: ws.id,
      ref: ws.id,
      index: ws.index,
      title: ws.title,
      custom_title: ws.customTitle,
      has_custom_title: ws.customTitle !== null && ws.customTitle.trim().length > 0,
      description: null,
      selected: ws.selected,
      pinned: false,
      listening_ports: [],
      remote: null,
      current_directory: ws.currentDirectory,
      custom_color: null,
      latest_conversation_message: null,
      latest_submitted_message: null,
      latest_submitted_at: null,
    };
  }

  private surfaceRow(surface: BridgeSurfaceRow): JsonObject {
    const fallbackTitle =
      surface.kind === "terminal" ? surface.shell : surface.url ?? surface.kind;
    return {
      id: surface.id,
      ref: surface.id,
      index: surface.index,
      type: surface.kind,
      title: surface.title ?? fallbackTitle,
      focused: surface.focused,
      pane_id: null,
      pane_ref: null,
      index_in_pane: surface.index,
      selected_in_pane: surface.focused,
    };
  }

  private findWorkspace(
    snapshot: BridgeSnapshot,
    ref: string,
  ): BridgeWorkspaceRow | undefined {
    return snapshot.workspaces.find((ws) => ws.id === ref);
  }

  /** Resolve `workspace_id` param → workspace row (default: selected). */
  private resolveWorkspace(
    snapshot: BridgeSnapshot,
    params: JsonObject,
  ): BridgeWorkspaceRow | undefined {
    const raw = stringParam(params, "workspace_id");
    if (raw === undefined) {
      return snapshot.workspaces.find((ws) => ws.selected) ?? snapshot.workspaces[0];
    }
    const ref = this.normalizeRef(raw);
    if (ref === undefined) return undefined;
    return this.findWorkspace(snapshot, ref);
  }

  // MARK: - system

  readonly system = {
    identify: async (params: JsonObject): Promise<ControlCallResult> => {
      const snapshot = await this.bridge.snapshot();
      const selected =
        snapshot.workspaces.find((ws) => ws.selected) ?? snapshot.workspaces[0];
      const caller = params["caller"];
      return ok({
        app: "cmux-win",
        version: APP_VERSION,
        server_pid: process.pid,
        platform: process.platform,
        focused_window: {
          ...this.windowRefs(),
          selected_workspace_id: selected?.id ?? null,
          selected_workspace_ref: selected?.id ?? null,
        },
        workspace_count: snapshot.workspaces.length,
        caller: typeof caller === "object" && caller !== null ? caller : null,
      });
    },
    capabilities: (): JsonObject => ({ app: "cmux-win", protocol: "cmux-v2" }),
    ping: (): FacadeResult => ok({ pong: true }),
  };

  // MARK: - workspace

  readonly workspace = {
    list: async (_params: JsonObject): Promise<ControlCallResult> => {
      const snapshot = await this.bridge.snapshot();
      return ok({
        ...this.windowRefs(),
        workspaces: snapshot.workspaces.map((ws) => this.workspaceRow(ws)),
      });
    },

    create: async (params: JsonObject): Promise<ControlCallResult> => {
      const title = stringParam(params, "title") ?? stringParam(params, "name");
      const cwd = stringParam(params, "cwd");
      const command = stringParam(params, "command");
      const created = (await this.bridge.call("workspace.create", {
        ...(title !== undefined ? { title } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(command !== undefined ? { command } : {}),
      })) as { workspaceId: string; index: number };
      const snapshot = await this.bridge.snapshot();
      const ws = this.findWorkspace(snapshot, created.workspaceId);
      return ok({
        ...this.windowRefs(),
        workspace_id: created.workspaceId,
        workspace_ref: created.workspaceId,
        index: created.index,
        title: ws?.title ?? title ?? "Terminal",
        ...(ws !== undefined ? { workspace: this.workspaceRow(ws) } : {}),
      });
    },

    select: async (params: JsonObject): Promise<ControlCallResult> => {
      const raw = stringParam(params, "workspace_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid workspace_id");
      }
      const ref = this.normalizeRef(raw);
      const found =
        ref !== undefined &&
        ((await this.bridge.call("workspace.select", { workspaceId: ref })) as boolean);
      if (!found) {
        return err("not_found", "Workspace not found", {
          workspace_id: ref ?? raw,
          workspace_ref: ref ?? raw,
        });
      }
      return ok({
        ...this.windowRefs(),
        workspace_id: ref,
        workspace_ref: ref,
      });
    },

    close: async (params: JsonObject): Promise<ControlCallResult> => {
      const raw = stringParam(params, "workspace_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid workspace_id");
      }
      const ref = this.normalizeRef(raw);
      const found =
        ref !== undefined &&
        ((await this.bridge.call("workspace.close", { workspaceId: ref })) as boolean);
      if (!found) {
        return err("not_found", "Workspace not found", {
          workspace_id: ref ?? raw,
          workspace_ref: ref ?? raw,
        });
      }
      return ok({
        ...this.windowRefs(),
        workspace_id: ref,
        workspace_ref: ref,
      });
    },

    reorder: (params: JsonObject): Promise<ControlCallResult> => this.reorderWorkspaces(params, false),
    reorderMany: (params: JsonObject): Promise<ControlCallResult> => this.reorderWorkspaces(params, true),
  };

  /**
   * `reorder-workspace(s)`: plan against the sidebar's current order, then apply it through
   * the sidebar's own reorder path (the renderer store), so drag, keyboard and CLI agree.
   */
  private async reorderWorkspaces(params: JsonObject, many: boolean): Promise<ControlCallResult> {
    const snapshot = await this.bridge.snapshot();
    const order = [...snapshot.workspaces].sort((a, b) => a.index - b.index).map((ws) => ws.id);
    const outcome = planFromParams(params, order, (raw) => {
      const ref = this.normalizeRef(raw);
      return ref !== undefined && order.includes(ref) ? ref : undefined;
    }, many);
    if (!outcome.ok) return err(outcome.error.code, outcome.error.message, outcome.error.data);
    const dryRun = params["dry_run"] === true;
    if (!dryRun) await this.bridge.call("workspace.reorder", { order: outcome.order });
    return ok(reorderPayload(outcome.plan, many, dryRun, (id) => id, this.windowRefs()));
  }

  // MARK: - surface

  readonly surface = {
    list: async (params: JsonObject): Promise<ControlCallResult> => {
      const snapshot = await this.bridge.snapshot();
      const ws = this.resolveWorkspace(snapshot, params);
      if (ws === undefined) {
        return err("not_found", "Workspace not found");
      }
      return ok({
        workspace_id: ws.id,
        workspace_ref: ws.id,
        surfaces: ws.surfaces.map((surface) => this.surfaceRow(surface)),
        ...this.windowRefs(),
      });
    },

    create: async (params: JsonObject): Promise<ControlCallResult> => {
      const snapshot = await this.bridge.snapshot();
      const ws = this.resolveWorkspace(snapshot, params);
      if (ws === undefined) {
        return err("not_found", "Workspace not found");
      }
      const created = (await this.bridge.call("surface.create", {
        workspaceId: ws.id,
      })) as { surfaceId: string } | null;
      if (created === null) {
        return err("internal_error", "Surface creation failed");
      }
      return ok({
        ...this.windowRefs(),
        workspace_id: ws.id,
        workspace_ref: ws.id,
        pane_id: null,
        pane_ref: null,
        surface_id: created.surfaceId,
        surface_ref: created.surfaceId,
        type: "terminal",
      });
    },

    focus: async (params: JsonObject): Promise<ControlCallResult> => {
      const raw = stringParam(params, "surface_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid surface_id");
      }
      const ref = this.normalizeRef(raw);
      if (ref === undefined) {
        return err("not_found", "Surface not found", { surface_id: raw });
      }
      const result = (await this.bridge.call("surface.focus", { surfaceId: ref })) as {
        workspaceId: string;
      } | null;
      if (result === null) {
        return err("not_found", "Surface not found", { surface_id: ref });
      }
      return ok({
        workspace_id: result.workspaceId,
        workspace_ref: result.workspaceId,
        surface_id: ref,
        surface_ref: ref,
        ...this.windowRefs(),
      });
    },

    close: async (params: JsonObject): Promise<ControlCallResult> => {
      const raw = stringParam(params, "surface_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid surface_id");
      }
      const ref = this.normalizeRef(raw);
      if (ref === undefined) {
        return err("not_found", "Surface not found", { surface_id: raw });
      }
      const result = (await this.bridge.call("surface.close", { surfaceId: ref })) as {
        workspaceId: string;
      } | null;
      if (result === null) {
        return err("not_found", "Surface not found", { surface_id: ref });
      }
      return ok({
        workspace_id: result.workspaceId,
        workspace_ref: result.workspaceId,
        surface_id: ref,
        surface_ref: ref,
        ...this.windowRefs(),
      });
    },
  };

  // MARK: - terminal

  readonly terminal = {
    send: (params: JsonObject): FacadeResult => this.sendToSurface(params),
    write: (params: JsonObject): FacadeResult => this.sendToSurface(params),
  };

  private async sendToSurface(params: JsonObject): Promise<ControlCallResult> {
    // Raw `text` — no trim (upstream …+Surface2.swift:217-222 semantics).
    const text = typeof params["text"] === "string" ? (params["text"] as string) : undefined;
    if (text === undefined) {
      return err("invalid_params", "Missing text");
    }

    const snapshot = await this.bridge.snapshot();
    const ws = this.resolveWorkspace(snapshot, params);
    if (ws === undefined) {
      return err("not_found", "Workspace not found");
    }

    const surfaceRaw = stringParam(params, "surface_id");
    let surface: BridgeSurfaceRow | undefined;
    let owner: BridgeWorkspaceRow | undefined = ws;
    if (surfaceRaw !== undefined) {
      const ref = this.normalizeRef(surfaceRaw);
      // An explicit surface target may live in ANY workspace (the CLI's
      // `send --surface surface:2` contract); search all of them.
      owner = undefined;
      for (const candidate of snapshot.workspaces) {
        const hit = candidate.surfaces.find((s) => ref !== undefined && s.id === ref);
        if (hit !== undefined) {
          surface = hit;
          owner = candidate;
          break;
        }
      }
      if (surface === undefined || owner === undefined) {
        return err("not_found", "Surface not found", { surface_id: ref ?? surfaceRaw });
      }
    } else {
      surface = ws.surfaces.find((s) => s.focused) ?? ws.surfaces[0];
      if (surface === undefined) {
        return err("not_found", "No focused surface");
      }
    }

    // The PTY spawns asynchronously after the store creates a surface; give a
    // just-created target a moment before failing.
    const deadline = Date.now() + SEND_SPAWN_WAIT_MS;
    while (!this.host.has(surface.id)) {
      if (Date.now() > deadline) {
        return err("invalid_state", "Surface has no live terminal", {
          surface_id: surface.id,
        });
      }
      await sleep(SEND_SPAWN_POLL_MS);
    }
    // `submit`: one AI message, submitted as its own message and never typed over the
    // owner's unsent input (it waits instead). Without it, raw keys go straight in.
    let delivery: JsonObject = {};
    if (params["submit"] === true && this.submitter !== null) {
      const result = await this.submitter.submit(surface.id, text);
      delivery = { submitted: true, delivered: result.delivered, queued: !result.delivered, waiting: result.waiting };
    } else {
      this.host.write(surface.id, text);
    }

    return ok({
      ...delivery,
      workspace_id: owner.id,
      workspace_ref: owner.id,
      surface_id: surface.id,
      surface_ref: surface.id,
      ...this.windowRefs(),
    });
  }
}
