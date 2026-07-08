/**
 * @cmux-win/wsl — WSL2 integration primitives for cmux-win (the greenfield
 * Windows differentiator). Pure builders/parsers plus the loopback-TCP relay
 * discovery files. All `wsl.exe` interaction is expressed as command builders
 * so the app/CLI own the actual process spawning (and tests stay host-agnostic).
 *
 * See README.md for the relay design + the Windows-ACL caveat.
 */

export { decodeWslOutput } from "./output.js";

export {
  type Distro,
  type DistroState,
  buildListDistrosCommand,
  buildStatusCommand,
  parseDistroList,
  parseDefaultDistroFromStatus,
} from "./distro.js";

export {
  isWindowsPath,
  isWslPath,
  winToWsl,
  wslToWin,
} from "./path.js";

export {
  type WslSpawnOptions,
  buildWslSpawn,
  buildWslExec,
} from "./spawn.js";

export {
  RELAY_VERSION,
  RELAY_FILE_NAME,
  RELAY_PASSWORD_FILE_NAME,
  type PasswordRef,
  type RelayInfo,
  type WriteRelayInput,
  type WrittenRelay,
  type RelayConnection,
  windowsRelayDir,
  relayFilePath,
  relayPasswordFilePath,
  parseRelayInfo,
  isRelayFileText,
  writeRelayFiles,
  removeRelayFiles,
  readRelayFile,
  readRelayPassword,
  resolveRelayConnection,
} from "./relay.js";

export {
  CLI_PATH_MARKER,
  type InstallCliOptions,
  type InstallStep,
  buildInstallSteps,
  buildInstallScript,
  buildInstallCliCommand,
} from "./install.js";
