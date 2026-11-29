import type { DianaProfile } from "../shared/diana";

/** Native-default profiles: no directory, so the CLI keeps its own login and environment. */
export const DEFAULT_PROFILES: DianaProfile[] = [
  { id: "claude-default", name: "Claude A", provider: "claude", configDir: null },
  { id: "codex-default", name: "Codex A", provider: "codex", configDir: null },
  { id: "hermes-default", name: "Hermes", provider: "hermes", configDir: null },
];
