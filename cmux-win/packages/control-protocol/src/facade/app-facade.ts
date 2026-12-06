/**
 * `AppFacade` — the seam the desktop app implements in M2 app-wiring. The
 * server maps dot-namespaced wire commands onto this interface; the wire
 * shapes (field names, error codes) are owned by the facade implementations
 * and must match upstream (see PROTOCOL-NOTES.md for the payload citations).
 */
import { ok, type ControlCallResult } from "../wire/codec.js";
import type { JsonObject } from "../wire/json.js";
import type { ControlServer } from "../server/control-server.js";

export type FacadeResult = ControlCallResult | Promise<ControlCallResult>;

export interface AppFacade {
  readonly system: {
    /** `system.identify` — server identity + caller context. Always ok. */
    identify(params: JsonObject): FacadeResult;
    /**
     * Extra `system.capabilities` fields; the server merges in the
     * `methods` array from its own registry.
     */
    capabilities(): JsonObject;
    /** `system.ping` — upstream returns `{"pong":true}`. */
    ping(): FacadeResult;
  };
  readonly workspace: {
    list(params: JsonObject): FacadeResult;
    create(params: JsonObject): FacadeResult;
    select(params: JsonObject): FacadeResult;
    close(params: JsonObject): FacadeResult;
    /** `workspace.reorder` — one workspace to an index or before/after another. */
    reorder(params: JsonObject): FacadeResult;
    /** `workspace.reorder_many` — the listed workspaces first, in that order. */
    reorderMany(params: JsonObject): FacadeResult;
  };
  readonly surface: {
    list(params: JsonObject): FacadeResult;
    create(params: JsonObject): FacadeResult;
    focus(params: JsonObject): FacadeResult;
    close(params: JsonObject): FacadeResult;
  };
  readonly terminal: {
    /** `surface.send_text` — text to a surface (submission semantics). */
    send(params: JsonObject): FacadeResult;
    /** Raw write to a surface PTY (`surface.write`, app-internal). */
    write(params: JsonObject): FacadeResult;
  };
}

/**
 * Registers the facade's command surface on a server, one wire method per
 * facade capability (upstream method names).
 */
export function attachFacade(server: ControlServer, facade: AppFacade): void {
  server.register("system.ping", () => facade.system.ping());
  server.register("system.identify", (params) => facade.system.identify(params));
  server.register("system.capabilities", () =>
    ok({ ...facade.system.capabilities(), methods: server.advertisedMethods() }),
  );
  server.register("workspace.list", (params) => facade.workspace.list(params));
  server.register("workspace.create", (params) => facade.workspace.create(params));
  server.register("workspace.select", (params) => facade.workspace.select(params));
  server.register("workspace.close", (params) => facade.workspace.close(params));
  server.register("workspace.reorder", (params) => facade.workspace.reorder(params));
  server.register("workspace.reorder_many", (params) => facade.workspace.reorderMany(params));
  server.register("surface.list", (params) => facade.surface.list(params));
  server.register("surface.create", (params) => facade.surface.create(params));
  server.register("surface.focus", (params) => facade.surface.focus(params));
  server.register("surface.close", (params) => facade.surface.close(params));
  server.register("surface.send_text", (params) => facade.terminal.send(params));
  server.register("surface.write", (params) => facade.terminal.write(params));
}
