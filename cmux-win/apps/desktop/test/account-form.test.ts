import { describe, expect, it } from "vitest";
import { chatAccountName, isAbsoluteWindowsPath, mergeProfiles, parseStoredProfiles, resolveSurfaceProfile, validateAccountDraft } from "../src/renderer/account-form";
import { DEFAULT_PROFILES } from "../src/renderer/default-profiles";
import type { DianaProfile } from "../src/shared/diana";

const custom: DianaProfile = { id: "c1", name: "Claude B", provider: "claude", configDir: "C:\\Accounts\\Claude B" };
const existing = [...DEFAULT_PROFILES, custom];

describe("account form validation", () => {
  it("accepts a new named profile with an absolute directory", () => {
    expect(validateAccountDraft({ name: "Claude C", provider: "claude", directory: "D:\\Accounts\\C" }, existing)).toBeNull();
    expect(validateAccountDraft({ name: "Codex B", provider: "codex", directory: "\\\\server\\share\\codex" }, existing)).toBeNull();
  });

  it("rejects missing, duplicate, relative and multi-line input", () => {
    expect(validateAccountDraft({ name: " ", provider: "claude", directory: "C:\\x" }, existing)).toMatch(/ชื่อ/);
    expect(validateAccountDraft({ name: "claude b", provider: "claude", directory: "C:\\x" }, existing)).toMatch(/ถูกใช้แล้ว/);
    expect(validateAccountDraft({ name: "N", provider: "claude", directory: "" }, existing)).toMatch(/โฟลเดอร์/);
    expect(validateAccountDraft({ name: "N", provider: "claude", directory: "relative\\dir" }, existing)).toMatch(/path เต็ม/);
    expect(validateAccountDraft({ name: "N", provider: "claude", directory: "C:\\a\nb" }, existing)).toMatch(/บรรทัดเดียว/);
  });

  it("allows the same name for a different provider but not the same directory twice", () => {
    expect(validateAccountDraft({ name: "Claude B", provider: "codex", directory: "C:\\other" }, existing)).toBeNull();
    expect(validateAccountDraft({ name: "Other", provider: "claude", directory: "c:/accounts/claude b/" }, existing)).toMatch(/ถูกใช้โดยบัญชีอื่น/);
  });

  it("recognises drive and UNC paths only", () => {
    expect(isAbsoluteWindowsPath("C:\\a")).toBe(true);
    expect(isAbsoluteWindowsPath("C:/a")).toBe(true);
    expect(isAbsoluteWindowsPath("\\\\host\\share")).toBe(true);
    expect(isAbsoluteWindowsPath("a\\b")).toBe(false);
    expect(isAbsoluteWindowsPath("/usr/bin")).toBe(false);
  });
});

describe("stored profile parsing", () => {
  it("binds a reference pane by its account ID even without a stored spawn profile", () => {
    expect(resolveSurfaceProfile({ diana: { profileId: custom.id } }, existing)).toEqual(custom);
  });

  it("uses the current account assignment instead of a stale restored directory", () => {
    const changed = { ...custom, configDir: "D:\\Accounts\\new-personal" };
    expect(resolveSurfaceProfile({ profile: custom, diana: { profileId: custom.id } }, [changed])).toEqual(changed);
  });

  it("never substitutes another stored account when a named assignment is missing", () => {
    expect(resolveSurfaceProfile({ profile: custom, diana: { profileId: "missing" } }, existing)).toBeUndefined();
    expect(resolveSurfaceProfile({}, existing)).toBeUndefined();
    expect(resolveSurfaceProfile({ profile: custom }, [])).toEqual(custom);
  });
  it("keeps only well-formed custom profiles and never throws", () => {
    expect(parseStoredProfiles(null)).toEqual([]);
    expect(parseStoredProfiles("not json")).toEqual([]);
    expect(parseStoredProfiles(JSON.stringify([custom, { id: 1 }, null, { ...custom, provider: "shell" }, { ...custom, configDir: null }]))).toEqual([custom, { ...custom, configDir: null }]);
  });

  it("keeps account assignments by stable ID, including a separately named native account", () => {
    const a = { ...DEFAULT_PROFILES[0]!, configDir: "C:\\Accounts\\ceo" };
    const b = { ...custom, id: "claude-b", configDir: null };
    const saved = mergeProfiles(DEFAULT_PROFILES, [a, b]);
    expect(saved.filter((profile) => profile.id === a.id)).toEqual([a]);
    expect(mergeProfiles(saved, [a, b])).toEqual(saved);
    expect(mergeProfiles(DEFAULT_PROFILES, parseStoredProfiles(JSON.stringify(saved)))).toEqual(saved);
  });
});

describe("chatAccountName (which account's limit a pane uses)", () => {
  const b: DianaProfile = { id: "claude-b", name: "Claude B", provider: "claude", configDir: String.raw`C:\Users\acer\.claude-accounts\claude-personal` };
  const profiles = [...DEFAULT_PROFILES, b];
  it("names the profile whose folder the chat runs in, however the path is spelled", () => {
    expect(chatAccountName({ configDir: "c:/users/acer/.claude-accounts/claude-personal/" }, profiles)).toBe("Claude B");
    expect(chatAccountName({ configDir: null }, profiles)).toBe("Claude A");
  });
  it("shows the folder name for an account with no profile, and nothing without a chat", () => {
    expect(chatAccountName({ configDir: String.raw`C:\Users\acer\.claude-accounts\claude-b` }, profiles)).toBe("claude-b");
    expect(chatAccountName(null, profiles)).toBe(null);
  });
});
