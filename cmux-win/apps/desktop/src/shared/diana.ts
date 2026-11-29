export type DianaProvider = "hermes" | "claude" | "codex" | "qwen";

/** Metadata only. The native CLI owns all credentials in this directory. */
export interface DianaProfile {
  id: string;
  name: string;
  provider: DianaProvider;
  configDir: string | null;
}

export interface DianaPane {
  label: string;
  role: string;
  provider: DianaProvider | null;
  profileId: string | null;
  resumeCommand?: string | null;
  resumeSessionId?: string | null;
  resumeProvider?: "claude" | "codex" | null;
}

export interface DianaContext {
  profiles?: DianaProfile[];
  cwd: string;
  home: string;
  defaultDirs: Record<DianaProvider, string>;
  nativeOverrides: Record<DianaProvider, string | null>;
  tools: Record<DianaProvider, boolean>;
}

export interface UsageWindow {
  label: string;
  usedPercent: number | null;
  resetsAt: number | null;
}

export interface DianaUsage {
  account?: { email: string; plan: string | null } | null;
  profileId: string;
  status: "available" | "unavailable" | "error";
  source: string;
  message: string;
  checkedAt: number;
  windows: UsageWindow[];
}
