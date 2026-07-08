/**
 * DockConfigService (M9) — reads the right-sidebar Dock config (`dock.json`),
 * exposing the panel order + default panel to the renderer over `dock:get`.
 *
 * cmux's dock.json is `{ "controls": [...] }` seeding terminal/browser Dock
 * panes (a Bonsplit container). cmux-win's Dock hosts fixed tool panels (file
 * explorer / feed / tasks / notifications), so we read a cmux-win subset —
 * `{ "panels": [...], "defaultPanel": "..." }` (order = array order, cmux
 * semantics) — via the same on-disk location convention as cmux.json's config
 * dir. Unknown panel ids are dropped; a missing/invalid file → sane defaults.
 * `CWINMUX_DOCK_CONFIG_PATH` overrides the path (used by the e2e).
 */
import { ipcMain } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseJsonc } from "@cmux-win/config";
import { Channels, type DockConfig } from "../../shared/ipc";
import { resolveConfigPath } from "../config/config-service";

/** The panel ids the cmux-win Dock knows how to host. */
export const KNOWN_DOCK_PANELS = ["files", "feed", "tasks", "notifications"] as const;
const DEFAULT_CONFIG: DockConfig = {
  panels: ["files", "feed", "tasks", "notifications"],
  defaultPanel: "files",
};

export function resolveDockConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CWINMUX_DOCK_CONFIG_PATH?.trim();
  if (override) return override;
  return join(dirname(resolveConfigPath(env)), "dock.json");
}

export function readDockConfig(env: NodeJS.ProcessEnv = process.env): DockConfig {
  const path = resolveDockConfigPath(env);
  if (!existsSync(path)) return DEFAULT_CONFIG;
  try {
    const raw = parseJsonc(readFileSync(path, "utf8")) as { panels?: unknown; defaultPanel?: unknown };
    const known = new Set<string>(KNOWN_DOCK_PANELS);
    const panels = Array.isArray(raw.panels)
      ? raw.panels.filter((p): p is string => typeof p === "string" && known.has(p))
      : [];
    const finalPanels = panels.length > 0 ? panels : DEFAULT_CONFIG.panels;
    const requestedDefault = typeof raw.defaultPanel === "string" ? raw.defaultPanel : undefined;
    const defaultPanel =
      requestedDefault && finalPanels.includes(requestedDefault) ? requestedDefault : finalPanels[0]!;
    return { panels: finalPanels, defaultPanel };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export class DockConfigService {
  registerIpc(): void {
    ipcMain.handle(Channels.dockGet, () => readDockConfig());
  }

  dispose(): void {
    ipcMain.removeHandler(Channels.dockGet);
  }
}
