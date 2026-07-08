/**
 * Handle (ref) normalization: UUIDs, `workspace:1` / `surface:2` refs, and
 * bare indexes are accepted wherever a command takes a handle
 * (docs/cli-contract.md:20-21). UUIDs and refs pass through to the server
 * (which resolves refs via its handle registry); indexes resolve CLI-side
 * against the corresponding list command.
 */
import { isUuid, type JsonObject } from "@cmux-win/control-protocol";
import { CLIError } from "./errors.js";
import type { CliClient } from "./io.js";

const REF_RE = /^(window|workspace|pane|surface|tab):\d+$/;
const INDEX_RE = /^\d+$/;

export type HandleForm = "uuid" | "ref" | "index" | "invalid";

/** Classifies a raw handle string. */
export function classifyHandle(raw: string): HandleForm {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "invalid";
  if (isUuid(trimmed)) return "uuid";
  if (REF_RE.test(trimmed)) return "ref";
  if (INDEX_RE.test(trimmed)) return "index";
  return "invalid";
}

/**
 * Normalizes a workspace handle. UUIDs/refs pass through; an index resolves
 * via `workspace.list` (matching each row's `index` field).
 */
export async function normalizeWorkspaceHandle(
  raw: string | undefined,
  client: CliClient,
  windowHandle?: string,
): Promise<string | undefined> {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  switch (classifyHandle(trimmed)) {
    case "uuid":
    case "ref":
      return trimmed;
    case "index": {
      const params: JsonObject = {};
      if (windowHandle !== undefined) params["window_id"] = windowHandle;
      const payload = await client.request("workspace.list", params);
      const rows = Array.isArray(payload["workspaces"])
        ? (payload["workspaces"] as JsonObject[])
        : [];
      const wanted = Number(trimmed);
      const row = rows.find((candidate) => candidate["index"] === wanted);
      const id = row !== undefined && typeof row["id"] === "string" ? row["id"] : undefined;
      if (id === undefined) {
        throw new CLIError(`Workspace index ${trimmed} not found`);
      }
      return id;
    }
    case "invalid":
      throw new CLIError(`Invalid workspace handle '${raw}'`);
  }
}

/**
 * Normalizes a surface handle. UUIDs/refs pass through; an index resolves via
 * `surface.list` inside the (optionally) given workspace.
 */
export async function normalizeSurfaceHandle(
  raw: string | undefined,
  client: CliClient,
  workspaceHandle?: string,
): Promise<string | undefined> {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  switch (classifyHandle(trimmed)) {
    case "uuid":
    case "ref":
      return trimmed;
    case "index": {
      const params: JsonObject = {};
      if (workspaceHandle !== undefined) params["workspace_id"] = workspaceHandle;
      const payload = await client.request("surface.list", params);
      const rows = Array.isArray(payload["surfaces"])
        ? (payload["surfaces"] as JsonObject[])
        : [];
      const wanted = Number(trimmed);
      const row = rows.find((candidate) => candidate["index"] === wanted);
      const id = row !== undefined && typeof row["id"] === "string" ? row["id"] : undefined;
      if (id === undefined) {
        throw new CLIError(`Surface index ${trimmed} not found`);
      }
      return id;
    }
    case "invalid":
      throw new CLIError(`Invalid surface handle '${raw}'`);
  }
}
