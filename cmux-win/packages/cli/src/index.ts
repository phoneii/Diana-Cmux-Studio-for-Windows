/** @cmux-win/cli — the cmux-win control CLI (pure `runCli` + bin wrapper). */
export { runCli, VERSION } from "./cli.js";
export { CLIError } from "./errors.js";
export {
  parseGlobalArgs,
  parseOption,
  parseRepeatedOption,
  parseFlag,
  unescapeSendText,
  type IdFormat,
  type ParsedGlobalArgs,
} from "./args.js";
export { formatIDs, jsonString, textHandle } from "./format.js";
export { classifyHandle, normalizeWorkspaceHandle, normalizeSurfaceHandle } from "./refs.js";
export type { CliIO, CliClient, ClientFactory } from "./io.js";
export { HELP_TEXT, WELCOME_TEXT, USAGE } from "./help.js";
