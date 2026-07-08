/**
 * Applies an `InstallPlan` (install or remove). Ported mechanics from wmux
 * `setupHooks.ts` (see ATTRIBUTION.md), generalized across the catalog's
 * JSON / TOML / generated-file targets:
 *   - atomic tmp+rename writes (a partial write never corrupts a user config)
 *   - prototype-pollution-safe JSON.parse reviver
 *   - corruption-aware load (abort rather than clobber a user's config)
 *   - marker-based idempotent install (re-running is a no-op) and surgical
 *     remove (only cwinmux-owned entries are touched)
 */

import * as nodeFs from "node:fs";
import type {
  ApplyOutcome,
  ApplyResult,
  BlockMutation,
  FileEdit,
  HookFs,
  InstallPlan,
  JsonHooksMutation,
  TomlFlagMutation,
  WriteFileMutation,
} from "./types.js";

/** Default filesystem seam over node:fs. */
export const nodeHookFs: HookFs = {
  existsSync: (p) => nodeFs.existsSync(p),
  readFileSync: (p) => nodeFs.readFileSync(p, "utf8"),
  writeFileSync: (p, d) => nodeFs.writeFileSync(p, d, "utf8"),
  renameSync: (from, to) => nodeFs.renameSync(from, to),
  mkdirSync: (p) => {
    nodeFs.mkdirSync(p, { recursive: true });
  },
  rmSync: (p) => {
    nodeFs.rmSync(p, { force: true });
  },
};

function dirname(p: string): string {
  // Handle both separators regardless of host, so a Windows path plans/applies
  // identically when tested on Linux.
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx <= 0 ? p : p.slice(0, idx);
}

function safeReviver(key: string, value: unknown): unknown {
  if (key === "__proto__" || key === "constructor" || key === "prototype") return undefined;
  return value;
}

class CorruptError extends Error {}

/** Parse JSON with prototype-pollution guard; throw CorruptError on bad input. */
function parseJsonObject(raw: string): Record<string, unknown> {
  if (raw.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw, safeReviver);
  } catch {
    throw new CorruptError("not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CorruptError("not a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function writeAtomic(fs: HookFs, path: string, data: string): void {
  const dir = dirname(path);
  if (dir && !fs.existsSync(dir)) fs.mkdirSync(dir);
  const tmp = path + ".tmp";
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, path);
}

// ----- JSON hooks -----------------------------------------------------------

interface HookLeaf {
  type?: string;
  command?: string;
  timeout?: number;
  [k: string]: unknown;
}
interface HookGroup {
  matcher?: string;
  hooks?: HookLeaf[];
  [k: string]: unknown;
}

function isOwnedGroup(group: unknown, marker: string): boolean {
  if (!group || typeof group !== "object") return false;
  // Flat style (Cursor): the group IS the leaf ({ command }).
  const flatCmd = (group as HookLeaf).command;
  if (typeof flatCmd === "string" && flatCmd.includes(marker)) return true;
  // Nested style: { matcher, hooks: [{ command }] }.
  const hooks = (group as HookGroup).hooks;
  if (!Array.isArray(hooks)) return false;
  return hooks.some((h) => h && typeof h === "object" && typeof h.command === "string" && h.command.includes(marker));
}

/** Strip cwinmux-owned groups from a hooks map. Returns count removed. */
function stripOwnedHooks(settings: Record<string, unknown>, marker: string): number {
  const hooks = settings.hooks;
  if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) return 0;
  const hooksMap = hooks as Record<string, unknown>;
  let removed = 0;
  for (const event of Object.keys(hooksMap)) {
    const groups = hooksMap[event];
    if (!Array.isArray(groups)) continue;
    const kept = groups.filter((g) => !isOwnedGroup(g, marker));
    removed += groups.length - kept.length;
    if (kept.length === 0) delete hooksMap[event];
    else hooksMap[event] = kept;
  }
  if (Object.keys(hooksMap).length === 0) delete settings.hooks;
  return removed;
}

function applyJsonHooks(fs: HookFs, edit: FileEdit, mutation: JsonHooksMutation, remove: boolean): ApplyResult {
  const base: Omit<ApplyResult, "status"> = { path: edit.path, role: edit.role };
  let existing: Record<string, unknown>;
  const fileExists = fs.existsSync(edit.path);
  if (fileExists) {
    try {
      existing = parseJsonObject(fs.readFileSync(edit.path));
    } catch (e) {
      return { ...base, status: "error", error: `${edit.path}: ${(e as Error).message} — refusing to overwrite` };
    }
  } else {
    if (remove) return { ...base, status: "absent" };
    existing = {};
  }

  if (remove) {
    const removed = stripOwnedHooks(existing, edit.marker);
    if (removed === 0) return { ...base, status: "absent" };
    writeAtomic(fs, edit.path, JSON.stringify(existing, null, 2) + "\n");
    return { ...base, status: "removed" };
  }

  // Snapshot to detect idempotent no-ops.
  const before = JSON.stringify(existing);
  stripOwnedHooks(existing, edit.marker);
  const hooksMap: Record<string, unknown> =
    existing.hooks && typeof existing.hooks === "object" && !Array.isArray(existing.hooks)
      ? (existing.hooks as Record<string, unknown>)
      : {};
  const flat = mutation.style === "flat";
  // Set version before touching hooks so the key order is stable across
  // re-installs (otherwise idempotency's string compare sees a false diff).
  if (flat && mutation.version !== undefined && existing.version === undefined) {
    existing.version = mutation.version;
  }
  for (const entry of mutation.entries) {
    // Flat style (Cursor): each event maps to a list of bare { command } leaves,
    // no matcher wrapper. Nested style: { matcher, hooks: [{ type, command }] }.
    const group: unknown = flat
      ? { command: entry.command }
      : ((): HookGroup => {
          const leaf: HookLeaf = { type: "command", command: entry.command };
          if (entry.timeoutMs !== undefined) leaf.timeout = entry.timeoutMs;
          return { matcher: entry.matcher, hooks: [leaf] };
        })();
    const prev = hooksMap[entry.event];
    hooksMap[entry.event] = Array.isArray(prev) ? [...prev, group] : [group];
  }
  existing.hooks = hooksMap;
  const after = JSON.stringify(existing);
  if (after === before) return { ...base, status: "unchanged" };
  writeAtomic(fs, edit.path, JSON.stringify(existing, null, 2) + "\n");
  return { ...base, status: fileExists ? "updated" : "installed" };
}

// ----- TOML flag ------------------------------------------------------------

function applyTomlFlag(fs: HookFs, edit: FileEdit, mutation: TomlFlagMutation, remove: boolean): ApplyResult {
  const base: Omit<ApplyResult, "status"> = { path: edit.path, role: edit.role };
  const exists = fs.existsSync(edit.path);
  const raw = exists ? fs.readFileSync(edit.path) : "";
  const lines = raw.length ? raw.split("\n") : [];
  const flagLine = `${mutation.key} = ${mutation.value}`;
  const markedIdx = lines.findIndex((l) => l.trim() === edit.marker);

  if (remove) {
    if (!exists || markedIdx < 0) return { ...base, status: "absent" };
    // Remove the marker line and the following flag line (if it is ours).
    const out = lines.slice();
    let count = 1;
    if (out[markedIdx + 1]?.trim() === flagLine) count = 2;
    out.splice(markedIdx, count);
    writeAtomic(fs, edit.path, out.join("\n"));
    return { ...base, status: "removed" };
  }

  if (markedIdx >= 0 && lines[markedIdx + 1]?.trim() === flagLine) {
    return { ...base, status: "unchanged" };
  }
  // Also treat a pre-existing (user-set) identical flag as satisfied.
  if (lines.some((l) => l.trim() === flagLine)) {
    return { ...base, status: "unchanged" };
  }
  const trailingNewline = raw.length > 0 && !raw.endsWith("\n");
  const block = `${trailingNewline ? "\n" : ""}${edit.marker}\n${flagLine}\n`;
  writeAtomic(fs, edit.path, raw + block);
  return { ...base, status: exists ? "updated" : "installed" };
}

// ----- Write file -----------------------------------------------------------

function applyWriteFile(fs: HookFs, edit: FileEdit, mutation: WriteFileMutation, remove: boolean): ApplyResult {
  const base: Omit<ApplyResult, "status"> = { path: edit.path, role: edit.role };
  const exists = fs.existsSync(edit.path);

  if (remove) {
    if (!exists) return { ...base, status: "absent" };
    // Only delete files that are ours.
    let owned = false;
    try {
      owned = fs.readFileSync(edit.path).includes(edit.marker);
    } catch {
      owned = false;
    }
    if (!owned) return { ...base, status: "absent" };
    fs.rmSync(edit.path);
    return { ...base, status: "removed" };
  }

  if (exists) {
    try {
      if (fs.readFileSync(edit.path) === mutation.content) return { ...base, status: "unchanged" };
    } catch {
      /* fall through to overwrite */
    }
  }
  writeAtomic(fs, edit.path, mutation.content);
  return { ...base, status: exists ? "updated" : "installed" };
}

// ----- Block (marker-fenced literal block: TOML array / YAML) ---------------

function applyBlock(fs: HookFs, edit: FileEdit, mutation: BlockMutation, remove: boolean): ApplyResult {
  const base: Omit<ApplyResult, "status"> = { path: edit.path, role: edit.role };
  const exists = fs.existsSync(edit.path);
  const raw = exists ? fs.readFileSync(edit.path) : "";
  const lines = raw.length ? raw.split("\n") : [];
  const beginIdx = lines.findIndex((l) => l.trim() === mutation.beginMarker);
  const endIdx = beginIdx >= 0 ? lines.findIndex((l, i) => i > beginIdx && l.trim() === mutation.endMarker) : -1;
  const block = [mutation.beginMarker, ...mutation.body.split("\n"), mutation.endMarker];

  if (remove) {
    if (!exists || beginIdx < 0 || endIdx < 0) return { ...base, status: "absent" };
    const out = [...lines.slice(0, beginIdx), ...lines.slice(endIdx + 1)];
    // Drop a single trailing blank line the block install may have left.
    while (out.length && out[out.length - 1]!.trim() === "") out.pop();
    writeAtomic(fs, edit.path, out.length ? out.join("\n") + "\n" : "");
    return { ...base, status: "removed" };
  }

  if (beginIdx >= 0 && endIdx >= 0) {
    const current = lines.slice(beginIdx, endIdx + 1).join("\n");
    if (current === block.join("\n")) return { ...base, status: "unchanged" };
    const out = [...lines.slice(0, beginIdx), ...block, ...lines.slice(endIdx + 1)];
    writeAtomic(fs, edit.path, out.join("\n") + (raw.endsWith("\n") ? "\n" : ""));
    return { ...base, status: "updated" };
  }

  const prefix = raw.length === 0 ? "" : raw.endsWith("\n") ? raw + "\n" : raw + "\n\n";
  writeAtomic(fs, edit.path, prefix + block.join("\n") + "\n");
  return { ...base, status: exists ? "updated" : "installed" };
}

// ----- Dispatch -------------------------------------------------------------

function applyEdit(fs: HookFs, edit: FileEdit, remove: boolean): ApplyResult {
  switch (edit.mutation.kind) {
    case "json-hooks":
      return applyJsonHooks(fs, edit, edit.mutation, remove);
    case "toml-flag":
      return applyTomlFlag(fs, edit, edit.mutation, remove);
    case "write-file":
      return applyWriteFile(fs, edit, edit.mutation, remove);
    case "block":
      return applyBlock(fs, edit, edit.mutation, remove);
  }
}

/** Installs every edit in a plan. Idempotent. */
export function applyInstall(plan: InstallPlan, fs: HookFs = nodeHookFs): ApplyOutcome {
  const results = plan.edits.map((e) => applyEdit(fs, e, false));
  return { agentId: plan.agentId, ok: results.every((r) => r.status !== "error"), results };
}

/** Removes every cwinmux-owned edit in a plan. Surgical + idempotent. */
export function applyRemove(plan: InstallPlan, fs: HookFs = nodeHookFs): ApplyOutcome {
  const results = plan.edits.map((e) => applyEdit(fs, e, true));
  return { agentId: plan.agentId, ok: results.every((r) => r.status !== "error"), results };
}

/** Installs the bridge script to its stable path (atomic). */
export function installBridge(bridgePath: string, content: string, fs: HookFs = nodeHookFs): void {
  writeAtomic(fs, bridgePath, content);
}
