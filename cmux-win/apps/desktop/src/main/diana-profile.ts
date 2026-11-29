import { isAbsolute } from "node:path";
import type { DianaProfile } from "../shared/diana";

const PROFILE_ENV = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  hermes: "HERMES_HOME",
  qwen: "QWEN_CODE_HOME",
} as const;

export function validateProfile(value: unknown): DianaProfile {
  if (!value || typeof value !== "object") throw new Error("Choose an account profile.");
  const profile = value as DianaProfile;
  if (!Object.hasOwn(PROFILE_ENV, profile.provider) || typeof profile.id !== "string" ||
      typeof profile.name !== "string" || profile.id.length > 100 || profile.name.length > 100) {
    throw new Error("Invalid account profile.");
  }
  if (profile.configDir !== null && (typeof profile.configDir !== "string" ||
      !isAbsolute(profile.configDir) || /[\x00-\x1f]/.test(profile.configDir))) {
    throw new Error("Choose an absolute account directory.");
  }
  return { id: profile.id, name: profile.name, provider: profile.provider, configDir: profile.configDir };
}

export function profileEnvironment(value: unknown): Record<string, string> {
  const profile = validateProfile(value);
  if (profile.configDir === null) return {};
  return { [PROFILE_ENV[profile.provider]]: profile.configDir };
}
