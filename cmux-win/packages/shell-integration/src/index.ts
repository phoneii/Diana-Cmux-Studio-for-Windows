/**
 * @cmux-win/shell-integration — OSC 133 in-band shell integration for cmux-win.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux),
 * MIT License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md.
 */

export type {
  IntegrationKind,
  ShellIntegrationPaths,
  SpawnInjection,
} from "./shell-integration.js";

export {
  BASH_INIT,
  BASH_SCRIPT_NAME,
  CMD_INIT,
  INTEGRATION_VERSION,
  PWSH_INIT,
  PWSH_SCRIPT_NAME,
  ZSH_DIR_NAME,
  ZSH_ENV,
  ZSH_LOGIN,
  ZSH_PROFILE,
  ZSH_RC,
  buildSpawnInjection,
  classifyShell,
  getShellIntegrationDir,
  materializeScripts,
  prepareSpawnInjection,
  scriptForKind,
} from "./shell-integration.js";
