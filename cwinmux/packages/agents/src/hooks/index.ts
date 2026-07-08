export { planInstall, GENERATED_FILE_MARKER, TOML_FLAG_MARKER, blockMarkers } from "./planner.js";
export { applyInstall, applyRemove, installBridge, nodeHookFs } from "./apply.js";
export {
  generateBridgeScript,
  bridgeCommand,
  defaultBridgeInstallPath,
  bridgeCmdPath,
  bridgeShPath,
  generateBridgeCmdShim,
  generateBridgeShShim,
  AGENT_HOOK_METHOD,
  BRIDGE_MARKER,
  BRIDGE_FILENAME,
  BRIDGE_CMD_FILENAME,
  BRIDGE_SH_FILENAME,
} from "./bridge.js";
export type {
  InstallContext,
  InstallPlan,
  FileEdit,
  Mutation,
  JsonHooksMutation,
  TomlFlagMutation,
  WriteFileMutation,
  BlockMutation,
  ApplyOutcome,
  ApplyResult,
  HookFs,
} from "./types.js";
