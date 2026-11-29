import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { DianaProfile } from "../shared/diana";
import { validateProfile } from "./diana-profile";

export function saveAccountProfiles(path: string, values: unknown): DianaProfile[] {
  if (!Array.isArray(values) || values.length > 256) throw new Error("Invalid account list.");
  const incoming = values.map(validateProfile);
  const existing: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
  if (!Array.isArray(existing)) throw new Error("Invalid saved account list.");
  const valid = existing.flatMap(value => { try { return [validateProfile(value)]; } catch { return []; } });
  const profiles = [...new Map([...valid, ...incoming].map(profile => [profile.id, profile])).values()];
  if (profiles.length > 256) throw new Error("Too many account profiles.");
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + ".tmp";
  writeFileSync(temporary, JSON.stringify(profiles, null, 2) + "\n", "utf8");
  renameSync(temporary, path);
  return profiles;
}
