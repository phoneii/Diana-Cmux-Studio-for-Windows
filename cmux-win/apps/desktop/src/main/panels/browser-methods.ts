/**
 * M6: `browser.*` control-socket methods (a subset of cmux's browser contract,
 * per docs/agent-browser-port-spec.md and the M6 task): open / navigate / back
 * / forward / reload / get-url / focus. Registered on the ControlServer like
 * the notification + wsl + agent method families.
 *
 * Surface creation goes through the renderer store (the single mutation path)
 * via the RendererBridge `panel.create` op; the live WebContentsView is driven
 * by the PanelService in this process. `browser.open` creates the surface, then
 * waits for the renderer's `panel:sync` to materialize the view before
 * returning decision-rich metadata (resolved surface + committed URL) so an
 * agent can make deterministic follow-up calls.
 */
import { err, ok, type ControlServer, type JsonObject } from "@cmux-win/control-protocol";
import type { RendererBridge } from "../control/renderer-bridge";
import type { PanelService } from "./panel-service";

const REF_RE = /^surface:\d+$/;
const OPEN_VIEW_WAIT_MS = 4_000;
const URL_SETTLE_WAIT_MS = 4_000;
const POLL_MS = 100;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function stringParam(params: JsonObject, key: string): string | undefined {
  const v = params[key];
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function normalizeSurfaceRef(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const t = raw.trim();
  return REF_RE.test(t) ? t : undefined;
}

export function registerBrowserMethods(
  server: ControlServer,
  resolveBridge: () => RendererBridge | null,
  panels: PanelService,
): void {
  /** The focused window's bridge (browser panes open in the focused window). */
  const b = (): RendererBridge => {
    const r = resolveBridge();
    if (r === null) throw new Error("No focused window");
    return r;
  };
  /** Resolve a `surface_id` param → a browser surface id, else the sole one. */
  async function resolveBrowserSurface(params: JsonObject): Promise<string | null> {
    const explicit = normalizeSurfaceRef(stringParam(params, "surface_id"));
    if (explicit !== undefined) return panels.has(explicit) ? explicit : null;
    // Fall back to the single live browser view when unambiguous.
    return panels.singleBrowserSurface();
  }

  server.register("browser.open", async (params) => {
    const url = stringParam(params, "url");
    if (url === undefined) return err("invalid_params", "Missing url");

    // Placement: a new workspace (target === "workspace" / new_workspace:true)
    // or a caller-relative split in the (optional) target workspace.
    const newWorkspace =
      params["new_workspace"] === true || stringParam(params, "target") === "workspace";
    const workspaceId = stringParam(params, "workspace_id");
    const created = (await b().call("panel.create", {
      kind: "browser",
      url,
      newWorkspace,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
    })) as { surfaceId: string; workspaceId: string } | null;
    if (created === null) return err("internal_error", "Browser surface creation failed");

    // Wait for the renderer to composite the view (panel:sync), then for the
    // first committed URL so the reply carries real state.
    const viewDeadline = Date.now() + OPEN_VIEW_WAIT_MS;
    while (!panels.has(created.surfaceId)) {
      if (Date.now() > viewDeadline) break;
      await sleep(POLL_MS);
    }
    const urlDeadline = Date.now() + URL_SETTLE_WAIT_MS;
    let committed = url;
    while (Date.now() < urlDeadline) {
      const state = panels.getState(created.surfaceId);
      if (state && state.url) {
        committed = state.url;
        break;
      }
      await sleep(POLL_MS);
    }
    return ok({
      surface_id: created.surfaceId,
      surface_ref: created.surfaceId,
      workspace_id: created.workspaceId,
      workspace_ref: created.workspaceId,
      type: "browser",
      url: committed,
    });
  });

  const navVerb = (action: "back" | "forward" | "reload") =>
    async (params: JsonObject) => {
      const surfaceId = await resolveBrowserSurface(params);
      if (surfaceId === null) return err("not_found", "Browser surface not found");
      panels.navigate({ surfaceId, action });
      return ok({ surface_id: surfaceId, surface_ref: surfaceId });
    };

  server.register("browser.navigate", async (params) => {
    const surfaceId = await resolveBrowserSurface(params);
    if (surfaceId === null) return err("not_found", "Browser surface not found");
    const url = stringParam(params, "url");
    if (url === undefined) return err("invalid_params", "Missing url");
    panels.navigate({ surfaceId, action: "loadURL", url });
    return ok({ surface_id: surfaceId, surface_ref: surfaceId, url });
  });

  server.register("browser.back", navVerb("back"));
  server.register("browser.forward", navVerb("forward"));
  server.register("browser.reload", navVerb("reload"));

  // Task-named `browser.get-url` plus the cmux-style `browser.url.get` alias.
  const getUrl = async (params: JsonObject) => {
    const surfaceId = await resolveBrowserSurface(params);
    if (surfaceId === null) return err("not_found", "Browser surface not found");
    // A just-opened view may not have committed yet; give it a moment.
    const deadline = Date.now() + URL_SETTLE_WAIT_MS;
    let state = panels.getState(surfaceId);
    while ((!state || !state.url) && Date.now() < deadline) {
      await sleep(POLL_MS);
      state = panels.getState(surfaceId);
    }
    return ok({
      surface_id: surfaceId,
      surface_ref: surfaceId,
      url: state?.url ?? "",
      title: state?.title ?? "",
      loading: state?.loading ?? false,
    });
  };
  server.register("browser.get-url", getUrl);
  server.register("browser.url.get", getUrl);

  server.register("browser.focus", async (params) => {
    const surfaceId = await resolveBrowserSurface(params);
    if (surfaceId === null) return err("not_found", "Browser surface not found");
    // Bring the owning workspace/surface to the foreground, then focus the view.
    await b().call("surface.focus", { surfaceId }).catch(() => {});
    panels.navigate({ surfaceId, action: "focus" });
    return ok({ surface_id: surfaceId, surface_ref: surfaceId });
  });

  // M6: markdown + diff viewer panes (`cmux-win markdown <file>` / `cmux-win diff`).
  async function openPanel(
    kind: "markdown" | "diff",
    filePath: string,
  ): Promise<{ surfaceId: string; workspaceId: string } | null> {
    return (await b().call("panel.create", { kind, filePath })) as {
      surfaceId: string;
      workspaceId: string;
    } | null;
  }

  server.register("markdown.open", async (params) => {
    const path = stringParam(params, "path");
    if (path === undefined) return err("invalid_params", "Missing path");
    const created = await openPanel("markdown", path);
    if (created === null) return err("internal_error", "Markdown surface creation failed");
    return ok({
      surface_id: created.surfaceId,
      surface_ref: created.surfaceId,
      workspace_id: created.workspaceId,
      workspace_ref: created.workspaceId,
      type: "markdown",
      path,
    });
  });

  server.register("diff.open", async (params) => {
    const cwd = stringParam(params, "cwd");
    if (cwd === undefined) return err("invalid_params", "Missing cwd");
    const created = await openPanel("diff", cwd);
    if (created === null) return err("internal_error", "Diff surface creation failed");
    return ok({
      surface_id: created.surfaceId,
      surface_ref: created.surfaceId,
      workspace_id: created.workspaceId,
      workspace_ref: created.workspaceId,
      type: "diff",
      cwd,
    });
  });
}
