import type { DianaProfile, DianaProvider } from "../shared/diana";

/** Environment variable the native CLI reads for a non-default profile directory. */
export const PROFILE_ENV: Record<DianaProvider, string> = {
  claude: "CLAUDE_CONFIG_DIR",
  codex: "CODEX_HOME",
  hermes: "HERMES_HOME",
  qwen: "QWEN_HOME",
};

/** Read-only view of saved profile assignments (names + directories only). */
export function parseStoredProfiles(raw: string | null): DianaProfile[] {
  try {
    const saved: unknown = JSON.parse(raw ?? "null");
    if (!Array.isArray(saved)) return [];
    return saved.filter((profile): profile is DianaProfile => Boolean(profile) && typeof profile.id === "string" &&
      typeof profile.name === "string" && ["claude", "codex", "hermes"].includes(profile.provider) && (profile.configDir === null || typeof profile.configDir === "string"));
  } catch { return []; }
}

export function mergeProfiles(base: readonly DianaProfile[], overrides: readonly DianaProfile[]): DianaProfile[] {
  return [...new Map([...base, ...overrides].map((profile) => [profile.id, profile])).values()];
}

export function resolveSurfaceProfile(
  surface: { profile?: DianaProfile; diana?: { profileId: string | null } }, profiles: readonly DianaProfile[],
): DianaProfile | undefined {
  const id = surface.diana?.profileId ?? surface.profile?.id;
  return profiles.find(profile => profile.id === id) ?? (surface.profile?.id === id ? surface.profile : undefined);
}

export function isAbsoluteWindowsPath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value);
}

function samePath(a: string, b: string): boolean {
  const norm = (value: string) => value.replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
  return norm(a) === norm(b);
}

/** Returns a user-facing problem, or null when the metadata can be saved. Pure; no filesystem access. */
export function validateAccountDraft(
  draft: { name: string; provider: DianaProvider; directory: string },
  existing: readonly DianaProfile[],
): string | null {
  const name = draft.name.trim();
  const directory = draft.directory.trim();
  if (!name) return "กรุณาตั้งชื่อบัญชีก่อน";
  if (existing.some((profile) => profile.provider === draft.provider && profile.name.toLowerCase() === name.toLowerCase())) {
    return `ชื่อ “${name}” ถูกใช้แล้วสำหรับ provider นี้ ตั้งชื่ออื่น`;
  }
  if (!directory) return "เลือกโฟลเดอร์ profile ก่อน";
  if (/[\r\n\0]/.test(directory)) return "path ต้องอยู่ในบรรทัดเดียว";
  if (!isAbsoluteWindowsPath(directory)) return "ใช้ path เต็ม เช่น C:\\Accounts\\Claude B";
  if (existing.some((profile) => profile.provider === draft.provider && profile.configDir !== null && samePath(profile.configDir, directory))) {
    return "โฟลเดอร์นี้ถูกใช้โดยบัญชีอื่นของ provider เดียวกันแล้ว";
  }
  return null;
}
