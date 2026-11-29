import { getInstance } from "./terminal-instance";
import { useDianaStore } from "./diana-state";
import { useWorkspaceStore } from "./store/workspaceStore";
import type { DianaProfile } from "../shared/diana";

const COMMANDS = { claude: "claude", codex: "codex", hermes: "hermes chat", qwen: "qwen" } as const;
const ENV_NAMES = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME", hermes: "HERMES_HOME", qwen: "QWEN_CODE_HOME" } as const;

/** Every command is fixed; profile paths are quoted for the actual terminal shell. */
export function agentCommand(profile: DianaProfile, shell: string, sessionId?: string, nativeDir?: string | null): string {
  let command: string = COMMANDS[profile.provider];
  if (!command) throw new Error("Unsupported agent.");
  if (sessionId) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(sessionId)) throw new Error("Invalid agent session ID.");
    if (profile.provider === "claude") command = `claude --resume ${sessionId}`;
    else if (profile.provider === "codex") command = `codex resume ${sessionId}`;
    else throw new Error("Resume is available for Claude and Codex sessions.");
  }
  if (profile.configDir === null && nativeDir === undefined) return command + "\r";
  const dir = profile.configDir ?? nativeDir;
  const key = ENV_NAMES[profile.provider];
  if (dir === null || dir === undefined) {
    if (shell === "powershell" || shell === "pwsh") return `Remove-Item Env:${key} -ErrorAction SilentlyContinue; ${command}\r`;
    if (shell === "cmd") return `set "${key}=" && ${command}\r`;
    return `unset ${key}; ${command}\r`;
  }
  if (/[\x00-\x1f]/.test(dir)) throw new Error("Invalid account directory.");
  if (shell === "powershell" || shell === "pwsh") {
    return `$env:${key} = '${dir.replaceAll("'", "''")}'; ${command}\r`;
  }
  if (shell === "cmd") {
    if (/["%\r\n]/.test(dir)) throw new Error("Use PowerShell for this account directory.");
    return `set "${key}=${dir}" && ${command}\r`;
  }
  return `${key}='${dir.replaceAll("'", "'\\''")}' ${command}\r`;
}

export function startAgent(surfaceId: string, profile: DianaProfile, sessionId?: string): void {
  const store = useWorkspaceStore.getState();
  const surface = store.surfaces[surfaceId];
  const instance = getInstance(surfaceId);
  if (!surface || !instance?.pid) throw new Error("Terminal is still opening. Try again in a moment.");
  if (useDianaStore.getState().launched[surfaceId]) throw new Error("An agent was already started in this pane. Use a new pane, or Ctrl+C to return to its shell.");
  const command = agentCommand(profile, surface.shell, sessionId, useDianaStore.getState().context?.nativeOverrides[profile.provider] ?? null);
  store.setSurfacePresentation(surfaceId, {
    label: profile.name,
    provider: profile.provider,
    role: surface.diana?.role ?? "Native CLI",
    profileId: profile.id,
  });
  store.setSurfaceProfile(surfaceId, profile);
  window.cwinmux.write(surfaceId, command);
  useDianaStore.getState().markLaunched(surfaceId);
  instance.focus();
}
