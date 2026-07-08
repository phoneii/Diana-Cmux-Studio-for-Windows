/**
 * Renderer config-store mirror.
 *
 * Mirrors main's ConfigService (the authoritative owner of cmux.json) into the
 * renderer so live reloads apply without a restart:
 *   - pane border colors → CSS custom properties on :root
 *     (`--cmux-pane-border`, `--cmux-active-pane-border`), consumed by the
 *     split dividers and focused-pane border in styles.css;
 *   - shortcut bindings → the keyboard dispatch layer rebuilds its resolver
 *     (see keybindings/dispatch.ts) whenever they change;
 *   - the resolved config + shortcut conflicts back the Settings UI.
 *
 * Installed once from App via `installConfig()`. The Settings window shares the
 * same store (both renderers subscribe to the same `config:changed` push).
 */
import { create } from "zustand";
import type { CmuxWinConfig, ConfigStatePayload, BindingConflict } from "../../shared/ipc";
import { DEFAULT_CONFIG } from "@cmux-win/config";
import { onConfigChanged } from "../keybindings/dispatch";

export interface ConfigStore {
  config: CmuxWinConfig;
  configPath: string;
  conflicts: BindingConflict[];
  apply: (payload: ConfigStatePayload) => void;
}

export const useConfigStore = create<ConfigStore>((set) => ({
  config: DEFAULT_CONFIG,
  configPath: "",
  conflicts: [],
  apply: (payload) => {
    set({
      config: payload.config,
      configPath: payload.configPath,
      conflicts: payload.shortcutConflicts,
    });
    applyPaneBorderVars(payload.config);
    // Rebuild the keyboard resolver from the new bindings (O(bindings)).
    onConfigChanged(payload.config.shortcutBindings);
  },
}));

function setVar(name: string, value: string | null): void {
  const root = document.documentElement;
  if (value === null) root.style.removeProperty(name);
  else root.style.setProperty(name, value);
}

function applyPaneBorderVars(config: CmuxWinConfig): void {
  setVar("--cmux-pane-border", config.paneBorderColor);
  setVar("--cmux-active-pane-border", config.activePaneBorderColor);
}

/** Fetch the initial config + subscribe to reloads. Returns the unsubscribe. */
export function installConfig(): () => void {
  void window.cwinmux.getConfig().then((payload) => useConfigStore.getState().apply(payload));
  return window.cwinmux.onConfig((payload) => useConfigStore.getState().apply(payload));
}
