/**
 * Workspace reorder planning for `workspace.reorder` / `workspace.reorder_many`
 * (upstream ControlCommandCoordinator+Workspace.swift). Pure: takes the current
 * order of workspace ids and returns the final order plus one plan item per
 * moved-by-request workspace, so every facade resolves targets identically.
 * cmux-win has no pinned group, so the whole list is one group.
 */
import type { JsonObject } from "../wire/json.js";

export interface ReorderPlanItem {
  readonly id: string;
  readonly fromIndex: number;
  readonly toIndex: number;
}

export interface ReorderError {
  readonly code: "invalid_params" | "not_found";
  readonly message: string;
  readonly data?: JsonObject;
}

export type ReorderOutcome =
  | { readonly ok: true; readonly order: string[]; readonly plan: ReorderPlanItem[] }
  | { readonly ok: false; readonly error: ReorderError };

/** Exactly one target: `index`, or before/after another workspace. */
export interface ReorderTarget {
  readonly index?: number;
  readonly before?: string;
  readonly after?: string;
}

/** `workspace.reorder`: move one workspace to an index or next to another one. */
export function planReorderOne(order: readonly string[], id: string, target: ReorderTarget): ReorderOutcome {
  const given = [target.index !== undefined, target.before !== undefined, target.after !== undefined].filter(Boolean).length;
  if (given !== 1) {
    return { ok: false, error: { code: "invalid_params", message: "Pass exactly one of index, before_workspace_id, after_workspace_id" } };
  }
  const from = order.indexOf(id);
  if (from < 0) return { ok: false, error: { code: "not_found", message: "Workspace not found", data: { workspace_id: id } } };
  const rest = order.filter((w) => w !== id);
  let to: number;
  if (target.index !== undefined) {
    if (!Number.isInteger(target.index)) return { ok: false, error: { code: "invalid_params", message: "index must be an integer" } };
    to = Math.max(0, Math.min(target.index, rest.length));
  } else {
    const anchor = (target.before ?? target.after)!;
    const at = rest.indexOf(anchor);
    if (at < 0) {
      return { ok: false, error: { code: "not_found", message: anchor === id ? "Cannot place a workspace next to itself" : "Workspace not found", data: { workspace_id: anchor } } };
    }
    to = target.before !== undefined ? at : at + 1;
  }
  rest.splice(to, 0, id);
  return { ok: true, order: rest, plan: [{ id, fromIndex: from, toIndex: to }] };
}

/** `workspace.reorder_many`: the listed workspaces first, in that order; the rest keep theirs. */
export function planReorderMany(order: readonly string[], ids: readonly string[]): ReorderOutcome {
  if (ids.length === 0) return { ok: false, error: { code: "invalid_params", message: "Missing workspace order" } };
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) return { ok: false, error: { code: "invalid_params", message: "Workspace listed twice", data: { workspace_id: id } } };
    if (!order.includes(id)) return { ok: false, error: { code: "not_found", message: "Workspace not found", data: { workspace_id: id } } };
    seen.add(id);
  }
  const next = [...ids, ...order.filter((w) => !seen.has(w))];
  return { ok: true, order: next, plan: ids.map((id, toIndex) => ({ id, fromIndex: order.indexOf(id), toIndex })) };
}

/**
 * Runs a `workspace.reorder` (`many` false) or `workspace.reorder_many` request against the
 * current order. `resolve` turns a wire handle (id or ref) into a workspace id, or undefined.
 */
export function planFromParams(
  params: JsonObject,
  order: readonly string[],
  resolve: (raw: string) => string | undefined,
  many: boolean,
): ReorderOutcome {
  const handle = (key: string): string | undefined | null => {
    const v = params[key];
    if (typeof v !== "string" || v.trim().length === 0) return undefined;
    return resolve(v.trim()) ?? null; // null: given but unknown
  };
  if (many) {
    const raw = params["workspace_ids"] ?? params["order"];
    if (!Array.isArray(raw)) return { ok: false, error: { code: "invalid_params", message: "Missing workspace order" } };
    const ids: string[] = [];
    for (const item of raw) {
      const id = typeof item === "string" ? resolve(item.trim()) : undefined;
      if (id === undefined) return { ok: false, error: { code: "invalid_params", message: "Invalid workspace in order", data: { workspace: typeof item === "string" ? item : String(item) } } };
      ids.push(id);
    }
    return planReorderMany(order, ids);
  }
  const id = handle("workspace_id");
  if (id === undefined) return { ok: false, error: { code: "invalid_params", message: "Missing or invalid workspace_id" } };
  if (id === null) return { ok: false, error: { code: "not_found", message: "Workspace not found", data: { workspace_id: String(params["workspace_id"]) } } };
  const before = handle("before_workspace_id");
  const after = handle("after_workspace_id");
  if (before === null || after === null) {
    return { ok: false, error: { code: "not_found", message: "Workspace not found", data: { workspace_id: String(params[before === null ? "before_workspace_id" : "after_workspace_id"]) } } };
  }
  const index = typeof params["index"] === "number" ? params["index"] : undefined;
  return planReorderOne(order, id, {
    ...(index !== undefined ? { index } : {}),
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
  });
}

/** Wire payload for a reorder result (upstream field names: plan, from_index, to_index, dry_run). */
export function reorderPayload(
  plan: readonly ReorderPlanItem[],
  many: boolean,
  dryRun: boolean,
  refOf: (id: string) => string,
  windowRefs: JsonObject,
): JsonObject {
  const items = plan.map((p) => ({
    workspace_id: p.id,
    workspace_ref: refOf(p.id),
    ...windowRefs,
    from_index: p.fromIndex,
    to_index: p.toIndex,
  }));
  const first = items[0];
  return {
    ...(many || first === undefined ? windowRefs : { ...first, index: first.to_index }),
    dry_run: dryRun,
    plan: items,
  };
}
