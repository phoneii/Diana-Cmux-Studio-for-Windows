/**
 * Renderer side of the control facade bridge.
 *
 * Main's DesktopAppFacade forwards control-socket commands here because the
 * workspace/split state lives in this process's zustand store (the single
 * mutation path — CLI, keyboard, and palette all converge on the same store
 * actions). Each request executes synchronously against the store and replies
 * with a plain-JSON result over `ctl:response`.
 *
 * Imported for its side effect from main.tsx (installControlBridge()).
 */
import type {
  BridgeSnapshot,
  BridgeSurfaceRow,
  BridgeWorkspaceRow,
  ControlBridgeRequest,
} from "../shared/ipc";
import {
  useWorkspaceStore,
  workspaceTitle,
  type LayoutNode,
  type NewWorkspaceOptions,
  type Workspace,
  type SurfaceMeta,
} from "./store/workspaceStore";
import { collectSurfaces, type TreeNode } from "./store/tree";
import { getPane } from "./pane-registry";
import { getInstance } from "./terminal-instance";
import { useDianaStore } from "./diana-state";
import type { DianaProfile } from "../shared/diana";
import { cleanPaneName, paneName } from "./pane-name";
import { unseenDone } from "./project-activity";
import { chatResumeCommand } from "./session-restore";
import { chatAccountName } from "./account-form";
import { useAgentStore } from "./store/agentStore";

/** Build a portable layout node (structural; no live ids) from a live tree. */
function captureLayoutNode(node: TreeNode, surfaces: Record<string, SurfaceMeta>, focusedId: string): LayoutNode {
  if (node.type === "leaf") {
    const meta = surfaces[node.surfaceId];
    return {
      type: "leaf",
      surface: {
        kind: meta?.kind ?? "terminal",
        cwd: meta?.cwd ?? null,
        shell: meta?.shell ?? "auto",
        distro: meta?.distro ?? null,
        url: meta?.url ?? null,
        filePath: meta?.filePath ?? null,
        focus: node.surfaceId === focusedId,
      },
    };
  }
  return {
    type: "split",
    orientation: node.orientation,
    ratio: node.ratio,
    first: captureLayoutNode(node.first, surfaces, focusedId),
    second: captureLayoutNode(node.second, surfaces, focusedId),
  };
}

function surfaceRows(
  ws: Workspace,
  surfaces: Record<string, SurfaceMeta>,
): BridgeSurfaceRow[] {
  return collectSurfaces(ws.tree).map((sid, index) => {
    const meta = surfaces[sid];
    return {
      id: sid,
      index,
      title: meta?.title ?? null,
      shell: meta?.shell ?? "auto",
      cwd: meta?.cwd ?? null,
      pid: meta?.pid ?? null,
      focused: sid === ws.focusedSurfaceId,
      kind: meta?.kind ?? "terminal",
      url: meta?.url ?? null,
    };
  });
}

function makeSnapshot(): BridgeSnapshot {
  const s = useWorkspaceStore.getState();
  const workspaces: BridgeWorkspaceRow[] = s.workspaces.map((ws, index) => ({
    id: ws.id,
    index,
    title: workspaceTitle(ws, s.surfaces),
    customTitle: ws.customTitle,
    selected: ws.id === s.activeWorkspaceId,
    focusedSurfaceId: ws.focusedSurfaceId,
    currentDirectory: s.surfaces[ws.focusedSurfaceId]?.cwd ?? null,
    surfaces: surfaceRows(ws, s.surfaces),
  }));
  return { activeWorkspaceId: s.activeWorkspaceId, workspaces };
}

function findWorkspaceOf(surfaceId: string): Workspace | undefined {
  return useWorkspaceStore
    .getState()
    .workspaces.find((ws) => collectSurfaces(ws.tree).includes(surfaceId));
}

/** Executes one bridge op. Throws on unknown op (reported as bridge error). */
function execute(op: ControlBridgeRequest["op"], args: Record<string, unknown>): unknown {
  const store = useWorkspaceStore.getState();

  switch (op) {
    case "snapshot":
      return makeSnapshot();

    case "workspace.create": {
      const opts: NewWorkspaceOptions = {};
      if (typeof args.cwd === "string" && args.cwd.length > 0) opts.cwd = args.cwd;
      if (typeof args.command === "string" && args.command.length > 0) opts.initialInput = `${args.command}\r`;
      store.newWorkspace(opts);
      const after = useWorkspaceStore.getState();
      const created = after.workspaces[after.workspaces.length - 1];
      if (!created) throw new Error("Workspace creation failed");
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (title.length > 0) after.setCustomTitle(created.id, title);
      return { workspaceId: created.id, index: after.workspaces.length - 1 };
    }

    case "workspace.select": {
      const id = String(args.workspaceId ?? "");
      if (!store.workspaces.some((ws) => ws.id === id)) return false;
      store.selectWorkspace(id);
      return true;
    }

    case "workspace.reorder": {
      // One move at a time through the sidebar's own reorderWorkspace (drag/keyboard path).
      const order = Array.isArray(args.order) ? args.order.filter((id): id is string => typeof id === "string") : [];
      order.forEach((id, to) => {
        const from = useWorkspaceStore.getState().workspaces.findIndex((ws) => ws.id === id);
        if (from >= 0 && from !== to) useWorkspaceStore.getState().reorderWorkspace(from, to);
      });
      return { order: useWorkspaceStore.getState().workspaces.map((ws) => ws.id) };
    }

    case "workspace.close": {
      const id = String(args.workspaceId ?? "");
      if (!store.workspaces.some((ws) => ws.id === id)) return false;
      store.closeWorkspace(id);
      return true;
    }

    case "surface.create": {
      const wsId = String(args.workspaceId ?? "");
      const ws = store.workspaces.find((w) => w.id === wsId);
      if (!ws) return null;
      store.splitRight(wsId);
      const after = useWorkspaceStore
        .getState()
        .workspaces.find((w) => w.id === wsId);
      if (!after) return null;
      return { surfaceId: after.focusedSurfaceId };
    }

    case "surface.focus": {
      const id = String(args.surfaceId ?? "");
      const ws = findWorkspaceOf(id);
      if (!ws) return null;
      store.selectWorkspace(ws.id);
      store.focusSurface(ws.id, id);
      queueMicrotask(() => getPane(id)?.focus());
      return { workspaceId: ws.id };
    }

    case "surface.close": {
      const id = String(args.surfaceId ?? "");
      const ws = findWorkspaceOf(id);
      if (!ws) return null;
      store.closeSurface(id);
      return { workspaceId: ws.id };
    }

    case "surface.present": {
      // Label a pane with the account an AI started in it (cmux-win delegate),
      // so the header/sidebar show "Claude B" and no "start agent" button.
      const id = typeof args.surfaceId === "string" ? args.surfaceId : "";
      const profile = args.profile as DianaProfile | undefined;
      if (!store.surfaces[id] || !profile || typeof profile.name !== "string") return null;
      // `moved`: limit failover switched the pane's account; keep its role and resume info.
      const before = args.moved === true ? store.surfaces[id]?.diana : undefined;
      store.setSurfacePresentation(id, { ...before, label: profile.name, provider: profile.provider, role: before?.role ?? "Delegated", profileId: profile.id });
      store.setSurfaceProfile(id, profile);
      useDianaStore.getState().markLaunched(id);
      return { surfaceId: id };
    }

    case "surface.sleepInfo": {
      // Pane sleep (main/agents/pane-sleep.ts): what only this window knows about a pane.
      const id = typeof args.surfaceId === "string" ? args.surfaceId : "";
      const meta = store.surfaces[id];
      const ws = findWorkspaceOf(id);
      const agent = useAgentStore.getState().view.surfaces[id];
      if (!meta || !ws || !agent?.chat) return null;
      const account = chatAccountName(agent.chat, useDianaStore.getState().profiles);
      return {
        focused: store.activeWorkspaceId === ws.id && ws.focusedSurfaceId === id,
        doneUnread: unseenDone(id),
        section: workspaceTitle(ws, store.surfaces),
        pane: paneName({ name: meta.name ?? null, title: meta.title ?? null, label: account ?? meta.diana?.label ?? null, agentName: agent.agentName, role: null }).title,
        account,
        resumeLine: chatResumeCommand(agent.chat, meta.shell),
      };
    }

    case "surface.screen": {
      // The bottom screen (not where the owner scrolled to): the input box lives there.
      const term = getInstance(typeof args.surfaceId === "string" ? args.surfaceId : "")?.term;
      if (!term) return null;
      const buf = term.buffer.active;
      const rows: string[] = [];
      for (let y = buf.baseY; y < buf.baseY + term.rows; y++) rows.push(buf.getLine(y)?.translateToString(true) ?? "");
      return { text: rows.join("\n") };
    }

    case "surface.rename": {
      // `cmux-win rename-tab`: an AI or script names a pane by its topic.
      const id = typeof args.surfaceId === "string" ? args.surfaceId : "";
      if (!store.surfaces[id]) return null;
      const name = typeof args.name === "string" ? cleanPaneName(args.name) : "";
      store.setSurfaceName(id, name || null);
      return { surfaceId: id, name: name || null };
    }

    case "layout.split": {
      // M8: the "new-split" primitive — split a workspace's focused pane into a
      // fresh terminal surface (claude-teams lands each teammate in one). The
      // new surface is focused; return it + its workspace so the caller can
      // spawn the teammate command into it.
      const wsId =
        typeof args.workspaceId === "string" && args.workspaceId.length > 0
          ? args.workspaceId
          : store.activeWorkspaceId;
      if (!store.workspaces.some((w) => w.id === wsId)) return null;
      const orientation = args.orientation === "vertical" ? "vertical" : "horizontal";
      const surfaceId = store.splitSurface(orientation, undefined, wsId);
      if (surfaceId === null) return null;
      return { surfaceId, workspaceId: wsId };
    }

    case "panel.create": {
      // M6: create a browser/markdown/diff surface — either as a new workspace
      // or a caller-relative split in the (optional) target workspace. Returns
      // the new surface + its owning workspace so browser.open can drive it.
      const kind = (args.kind as "browser" | "markdown" | "diff") ?? "browser";
      const opts: {
        kind: "browser" | "markdown" | "diff";
        url?: string;
        filePath?: string;
      } = { kind };
      if (typeof args.url === "string") opts.url = args.url;
      if (typeof args.filePath === "string") opts.filePath = args.filePath;

      if (args.newWorkspace === true) {
        store.newWorkspace(opts);
        const after = useWorkspaceStore.getState();
        const created = after.workspaces[after.workspaces.length - 1];
        if (!created) return null;
        return { surfaceId: created.focusedSurfaceId, workspaceId: created.id };
      }

      const wsId =
        typeof args.workspaceId === "string" && args.workspaceId.length > 0
          ? args.workspaceId
          : store.activeWorkspaceId;
      if (!store.workspaces.some((w) => w.id === wsId)) return null;
      const surfaceId = store.splitSurface("horizontal", opts, wsId);
      if (surfaceId === null) return null;
      store.selectWorkspace(wsId);
      return { surfaceId, workspaceId: wsId };
    }

    case "workspace.captureLayout": {
      // M9 saved layouts: snapshot a workspace's split tree + surface kinds/cwds
      // into a portable layout node (no live ids). Default = active workspace.
      const wsId =
        typeof args.workspaceId === "string" && args.workspaceId.length > 0
          ? args.workspaceId
          : store.activeWorkspaceId;
      const ws = store.workspaces.find((w) => w.id === wsId);
      if (!ws) return null;
      const layout = captureLayoutNode(ws.tree, store.surfaces, ws.focusedSurfaceId);
      const cwd = store.surfaces[ws.focusedSurfaceId]?.cwd ?? null;
      return {
        name: workspaceTitle(ws, store.surfaces),
        cwd,
        surfaceCount: collectSurfaces(ws.tree).length,
        layout,
      };
    }

    case "workspace.applyLayout": {
      // M9: build a NEW workspace from a captured layout (spawns shells at cwds).
      const layout = args.layout as LayoutNode | undefined;
      if (!layout || typeof layout !== "object") return null;
      const workspaceId = store.applyLayout(layout);
      if (workspaceId === null) return null;
      queueMicrotask(() => {
        const ws = useWorkspaceStore.getState().workspaces.find((w) => w.id === workspaceId);
        if (ws) getPane(ws.focusedSurfaceId)?.focus();
      });
      return { workspaceId };
    }

    default:
      throw new Error(`Unknown bridge op: ${String(op)}`);
  }
}

/** Subscribes to bridge requests. Returns the unsubscribe (for HMR hygiene). */
export function installControlBridge(): () => void {
  return window.cwinmux.onControlRequest((request) => {
    try {
      const result = execute(request.op, request.args ?? {});
      window.cwinmux.controlRespond({ id: request.id, ok: true, result });
    } catch (error) {
      window.cwinmux.controlRespond({
        id: request.id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });
}
