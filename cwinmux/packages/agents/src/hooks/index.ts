export { planInstall, GENERATED_FILE_MARKER, TOML_FLAG_MARKER } from "./planner.js";
export { applyInstall, applyRemove, installBridge, nodeHookFs } from "./apply.js";
export {
  generateBridgeScript,
  bridgeCommand,
  defaultBridgeInstallPath,
  AGENT_HOOK_METHOD,
  BRIDGE_MARKER,
  BRIDGE_FILENAME,
} from "./bridge.js";
export type {
  InstallContext,
  InstallPlan,
  FileEdit,
  Mutation,
  JsonHooksMutation,
  TomlFlagMutation,
  WriteFileMutation,
  ApplyOutcome,
  ApplyResult,
  HookFs,
} from "./types.js";
