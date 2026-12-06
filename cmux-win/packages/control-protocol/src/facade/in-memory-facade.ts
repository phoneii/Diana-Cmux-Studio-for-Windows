/**
 * `InMemoryFacade` — a test fake implementing the `AppFacade` seam with the
 * upstream wire payload shapes (field names cited in PROTOCOL-NOTES.md):
 * - workspace rows per ControlCommandCoordinator+Workspace.swift:83-103
 * - surface rows per ControlCommandCoordinator+Surface.swift:149-180
 * - error codes/messages per the same coordinator bodies.
 */
import { randomUUID } from "node:crypto";
import { err, ok, type ControlCallResult } from "../wire/codec.js";
import type { JsonObject, JsonValue } from "../wire/json.js";
import { HandleRegistry } from "../wire/handle-registry.js";
import type { AppFacade } from "./app-facade.js";
import { planFromParams, reorderPayload } from "./workspace-order.js";
import type { EventBus } from "../server/event-bus.js";

export interface InMemorySurface {
  readonly id: string;
  type: string;
  title: string;
  focused: boolean;
}

export interface InMemoryWorkspace {
  readonly id: string;
  title: string;
  customTitle: string | null;
  description: string | null;
  pinned: boolean;
  currentDirectory: string | null;
  surfaces: InMemorySurface[];
}

export interface RecordedSend {
  readonly surfaceId: string;
  readonly text: string;
  readonly raw: boolean;
  /** `send --submit`: deliver as one submitted AI message (present only when asked). */
  readonly submit?: true;
}

export interface InMemoryFacadeOptions {
  /** Emit model lifecycle events onto this bus when provided. */
  readonly eventBus?: EventBus;
  /** Seed workspaces; a single "main" workspace is created when omitted. */
  readonly workspaces?: ReadonlyArray<{
    readonly title: string;
    readonly surfaceTitles?: readonly string[];
  }>;
}

function newUuid(): string {
  return randomUUID().toUpperCase();
}

/** An in-memory `AppFacade` for tests and the CLI demo. */
export class InMemoryFacade implements AppFacade {
  readonly handles = new HandleRegistry();
  readonly windowId: string = newUuid();
  readonly sends: RecordedSend[] = [];
  workspaces: InMemoryWorkspace[] = [];
  selectedIndex = 0;

  private readonly eventBus: EventBus | undefined;

  constructor(options: InMemoryFacadeOptions = {}) {
    this.eventBus = options.eventBus;
    const seeds = options.workspaces ?? [{ title: "main", surfaceTitles: ["zsh"] }];
    for (const seed of seeds) {
      this.addWorkspace(seed.title, seed.surfaceTitles ?? ["shell"]);
    }
    this.handles.ensureRef("window", this.windowId);
  }

  private addWorkspace(title: string, surfaceTitles: readonly string[]): InMemoryWorkspace {
    const workspace: InMemoryWorkspace = {
      id: newUuid(),
      title,
      customTitle: null,
      description: null,
      pinned: false,
      currentDirectory: null,
      surfaces: surfaceTitles.map((surfaceTitle, index) => ({
        id: newUuid(),
        type: "terminal",
        title: surfaceTitle,
        focused: index === 0,
      })),
    };
    this.workspaces.push(workspace);
    return workspace;
  }

  private stringParam(params: JsonObject, key: string): string | undefined {
    const value = params[key];
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  private resolveWorkspace(params: JsonObject): InMemoryWorkspace | undefined {
    const raw = this.stringParam(params, "workspace_id");
    if (raw === undefined) return this.workspaces[this.selectedIndex];
    const id = this.handles.resolveHandle(raw);
    if (id === undefined) return undefined;
    return this.workspaces.find((ws) => ws.id.toLowerCase() === id.toLowerCase());
  }

  private workspaceRow(workspace: InMemoryWorkspace, index: number, selected: boolean): JsonObject {
    return {
      id: workspace.id,
      ref: this.handles.ensureRef("workspace", workspace.id),
      index,
      title: workspace.customTitle ?? workspace.title,
      custom_title: workspace.customTitle,
      has_custom_title: workspace.customTitle !== null && workspace.customTitle.trim().length > 0,
      description: workspace.description,
      selected,
      pinned: workspace.pinned,
      listening_ports: [],
      remote: null,
      current_directory: workspace.currentDirectory,
      custom_color: null,
      latest_conversation_message: null,
      latest_submitted_message: null,
      latest_submitted_at: null,
    };
  }

  private windowRefs(): { window_id: JsonValue; window_ref: JsonValue } {
    return {
      window_id: this.windowId,
      window_ref: this.handles.ensureRef("window", this.windowId),
    };
  }

  // MARK: - system

  readonly system = {
    identify: (params: JsonObject): ControlCallResult => {
      const selected = this.workspaces[this.selectedIndex];
      const caller = params["caller"];
      return ok({
        app: "cmux-win",
        version: "0.1.0",
        server_pid: process.pid,
        focused_window: {
          ...this.windowRefs(),
          selected_workspace_id: selected?.id ?? null,
          selected_workspace_ref:
            selected !== undefined ? this.handles.ensureRef("workspace", selected.id) : null,
        },
        workspace_count: this.workspaces.length,
        caller: typeof caller === "object" && caller !== null ? caller : null,
      });
    },
    capabilities: (): JsonObject => ({ app: "cmux-win", protocol: "cmux-v2" }),
    ping: (): ControlCallResult => ok({ pong: true }),
  };

  // MARK: - workspace

  readonly workspace = {
    list: (params: JsonObject): ControlCallResult => {
      void params;
      return ok({
        ...this.windowRefs(),
        workspaces: this.workspaces.map((workspace, index) =>
          this.workspaceRow(workspace, index, index === this.selectedIndex),
        ),
      });
    },

    create: (params: JsonObject): ControlCallResult => {
      const title = this.stringParam(params, "title") ?? this.stringParam(params, "name") ?? "";
      const workspace = this.addWorkspace(
        title.length > 0 ? title : `workspace ${this.workspaces.length + 1}`,
        ["shell"],
      );
      if (title.length > 0) workspace.customTitle = title;
      const cwd = this.stringParam(params, "cwd") ?? this.stringParam(params, "working_directory");
      if (cwd !== undefined) workspace.currentDirectory = cwd;
      const description = this.stringParam(params, "description");
      if (description !== undefined) workspace.description = description;
      this.selectedIndex = this.workspaces.length - 1;
      this.eventBus?.emit({
        name: "workspace.created",
        category: "workspace",
        source: "workspace.lifecycle",
        workspaceId: workspace.id,
        windowId: this.windowId,
        payload: { origin: "socket" },
      });
      return ok({
        ...this.windowRefs(),
        workspace_id: workspace.id,
        workspace_ref: this.handles.ensureRef("workspace", workspace.id),
        index: this.selectedIndex,
        title: workspace.customTitle ?? workspace.title,
        workspace: this.workspaceRow(workspace, this.selectedIndex, true),
      });
    },

    select: (params: JsonObject): ControlCallResult => {
      const raw = this.stringParam(params, "workspace_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid workspace_id");
      }
      const id = this.handles.resolveHandle(raw);
      const index =
        id !== undefined
          ? this.workspaces.findIndex((ws) => ws.id.toLowerCase() === id.toLowerCase())
          : -1;
      if (index === -1) {
        const notFoundId = id ?? raw;
        return err("not_found", "Workspace not found", {
          workspace_id: notFoundId,
          workspace_ref: id !== undefined ? this.handles.ensureRef("workspace", id) : raw,
        });
      }
      this.selectedIndex = index;
      const workspace = this.workspaces[index]!;
      this.eventBus?.emit({
        name: "workspace.selected",
        category: "workspace",
        source: "workspace.lifecycle",
        workspaceId: workspace.id,
        windowId: this.windowId,
        payload: { index },
      });
      return ok({
        ...this.windowRefs(),
        workspace_id: workspace.id,
        workspace_ref: this.handles.ensureRef("workspace", workspace.id),
      });
    },

    close: (params: JsonObject): ControlCallResult => {
      const raw = this.stringParam(params, "workspace_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid workspace_id");
      }
      const id = this.handles.resolveHandle(raw);
      const index =
        id !== undefined
          ? this.workspaces.findIndex((ws) => ws.id.toLowerCase() === id.toLowerCase())
          : -1;
      if (index === -1) {
        return err("not_found", "Workspace not found", {
          workspace_id: id ?? raw,
          workspace_ref: id !== undefined ? this.handles.ensureRef("workspace", id) : raw,
        });
      }
      const workspace = this.workspaces[index]!;
      if (workspace.pinned) {
        return err("protected", "Unpin the workspace before closing it", {
          ...this.windowRefs(),
          workspace_id: workspace.id,
          workspace_ref: this.handles.ensureRef("workspace", workspace.id),
          pinned: true,
        });
      }
      this.workspaces.splice(index, 1);
      if (this.selectedIndex >= this.workspaces.length) {
        this.selectedIndex = Math.max(0, this.workspaces.length - 1);
      }
      this.eventBus?.emit({
        name: "workspace.closed",
        category: "workspace",
        source: "workspace.lifecycle",
        workspaceId: workspace.id,
        windowId: this.windowId,
        payload: {},
      });
      return ok({
        ...this.windowRefs(),
        workspace_id: workspace.id,
        workspace_ref: this.handles.ensureRef("workspace", workspace.id),
      });
    },
    reorder: (params: JsonObject): ControlCallResult => this.reorderWorkspaces(params, false),
    reorderMany: (params: JsonObject): ControlCallResult => this.reorderWorkspaces(params, true),
  };

  private reorderWorkspaces(params: JsonObject, many: boolean): ControlCallResult {
    const byLower = new Map(this.workspaces.map((ws) => [ws.id.toLowerCase(), ws.id]));
    const resolve = (raw: string): string | undefined => {
      const id = this.handles.resolveHandle(raw);
      return id === undefined ? undefined : byLower.get(id.toLowerCase());
    };
    const outcome = planFromParams(params, this.workspaces.map((ws) => ws.id), resolve, many);
    if (!outcome.ok) return err(outcome.error.code, outcome.error.message, outcome.error.data);
    const dryRun = params["dry_run"] === true;
    if (!dryRun) {
      const selectedId = this.workspaces[this.selectedIndex]?.id;
      const byId = new Map(this.workspaces.map((ws) => [ws.id, ws]));
      this.workspaces = outcome.order.map((id) => byId.get(id)!);
      this.selectedIndex = Math.max(0, this.workspaces.findIndex((ws) => ws.id === selectedId));
    }
    return ok(reorderPayload(outcome.plan, many, dryRun, (id) => this.handles.ensureRef("workspace", id), this.windowRefs()));
  }

  // MARK: - surface

  readonly surface = {
    list: (params: JsonObject): ControlCallResult => {
      const workspace = this.resolveWorkspace(params);
      if (workspace === undefined) {
        return err("not_found", "Workspace not found");
      }
      return ok({
        workspace_id: workspace.id,
        workspace_ref: this.handles.ensureRef("workspace", workspace.id),
        surfaces: workspace.surfaces.map((surface, index) => ({
          id: surface.id,
          ref: this.handles.ensureRef("surface", surface.id),
          index,
          type: surface.type,
          title: surface.title,
          focused: surface.focused,
          pane_id: null,
          pane_ref: null,
          index_in_pane: index,
          selected_in_pane: surface.focused,
        })),
        ...this.windowRefs(),
      });
    },

    create: (params: JsonObject): ControlCallResult => {
      const workspace = this.resolveWorkspace(params);
      if (workspace === undefined) {
        return err("not_found", "Workspace not found");
      }
      const type = this.stringParam(params, "type") ?? "terminal";
      const surface: InMemorySurface = {
        id: newUuid(),
        type,
        title: this.stringParam(params, "title") ?? type,
        focused: false,
      };
      workspace.surfaces.push(surface);
      this.eventBus?.emit({
        name: "surface.created",
        category: "surface",
        source: "socket.v2",
        workspaceId: workspace.id,
        surfaceId: surface.id,
        windowId: this.windowId,
        payload: { kind: type },
      });
      return ok({
        ...this.windowRefs(),
        workspace_id: workspace.id,
        workspace_ref: this.handles.ensureRef("workspace", workspace.id),
        pane_id: null,
        pane_ref: null,
        surface_id: surface.id,
        surface_ref: this.handles.ensureRef("surface", surface.id),
        type: surface.type,
      });
    },

    focus: (params: JsonObject): ControlCallResult => {
      const raw = this.stringParam(params, "surface_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid surface_id");
      }
      const id = this.handles.resolveHandle(raw);
      for (const workspace of this.workspaces) {
        const target = workspace.surfaces.find(
          (surface) => id !== undefined && surface.id.toLowerCase() === id.toLowerCase(),
        );
        if (target !== undefined) {
          for (const surface of workspace.surfaces) surface.focused = surface === target;
          this.eventBus?.emit({
            name: "surface.focused",
            category: "surface",
            source: "socket.v2",
            workspaceId: workspace.id,
            surfaceId: target.id,
            windowId: this.windowId,
            payload: {},
          });
          return ok({
            workspace_id: workspace.id,
            workspace_ref: this.handles.ensureRef("workspace", workspace.id),
            surface_id: target.id,
            surface_ref: this.handles.ensureRef("surface", target.id),
            ...this.windowRefs(),
          });
        }
      }
      return err("not_found", "Surface not found", { surface_id: id ?? raw });
    },

    close: (params: JsonObject): ControlCallResult => {
      const raw = this.stringParam(params, "surface_id");
      if (raw === undefined) {
        return err("invalid_params", "Missing or invalid surface_id");
      }
      const id = this.handles.resolveHandle(raw);
      for (const workspace of this.workspaces) {
        const index = workspace.surfaces.findIndex(
          (surface) => id !== undefined && surface.id.toLowerCase() === id.toLowerCase(),
        );
        if (index !== -1) {
          if (workspace.surfaces.length === 1) {
            return err("invalid_state", "Cannot close the last surface");
          }
          const [closed] = workspace.surfaces.splice(index, 1);
          return ok({
            workspace_id: workspace.id,
            workspace_ref: this.handles.ensureRef("workspace", workspace.id),
            surface_id: closed!.id,
            surface_ref: this.handles.ensureRef("surface", closed!.id),
            ...this.windowRefs(),
          });
        }
      }
      return err("not_found", "Surface not found", { surface_id: id ?? raw });
    },
  };

  // MARK: - terminal

  readonly terminal = {
    send: (params: JsonObject): ControlCallResult => this.sendToSurface(params, false),
    write: (params: JsonObject): ControlCallResult => this.sendToSurface(params, true),
  };

  private sendToSurface(params: JsonObject, raw: boolean): ControlCallResult {
    // Legacy `params["text"] as? String` — no trim (…+Surface2.swift:217-222).
    const text = typeof params["text"] === "string" ? (params["text"] as string) : undefined;
    if (text === undefined) {
      return err("invalid_params", "Missing text");
    }
    const workspace = this.resolveWorkspace(params);
    if (workspace === undefined) {
      return err("not_found", "Workspace not found");
    }
    const surfaceRaw = this.stringParam(params, "surface_id");
    let surface: InMemorySurface | undefined;
    if (surfaceRaw !== undefined) {
      const id = this.handles.resolveHandle(surfaceRaw);
      surface = workspace.surfaces.find(
        (candidate) => id !== undefined && candidate.id.toLowerCase() === id.toLowerCase(),
      );
      if (surface === undefined) {
        return err("not_found", "Surface not found", { surface_id: id ?? surfaceRaw });
      }
    } else {
      surface = workspace.surfaces.find((candidate) => candidate.focused) ?? workspace.surfaces[0];
      if (surface === undefined) {
        return err("not_found", "No focused surface");
      }
    }
    this.sends.push(params["submit"] === true ? { surfaceId: surface.id, text, raw, submit: true } : { surfaceId: surface.id, text, raw });
    this.eventBus?.emit({
      name: "surface.input_sent",
      category: "surface",
      source: "socket.v2",
      workspaceId: workspace.id,
      surfaceId: surface.id,
      windowId: this.windowId,
      payload: { text_length: text.length, redacted_fields: ["text"] },
    });
    return ok({
      workspace_id: workspace.id,
      workspace_ref: this.handles.ensureRef("workspace", workspace.id),
      surface_id: surface.id,
      surface_ref: this.handles.ensureRef("surface", surface.id),
      ...this.windowRefs(),
    });
  }
}
