import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { saveAccountProfiles } from "../src/main/account-registry";

const directories: string[] = [];
function registry() {
  const directory = mkdtempSync(join(tmpdir(), "cmux-registry-test-"));
  directories.push(directory);
  return join(directory, "accounts.json");
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const a = { id: "a", name: "Claude A", provider: "claude", configDir: null };
const b = { id: "b", name: "Claude B", provider: "claude", configDir: join(tmpdir(), "account-b") };

it("writes public metadata and makes a new account available without discarding earlier accounts", () => {
  const path = registry();
  saveAccountProfiles(path, [a]);
  expect(saveAccountProfiles(path, [b])).toEqual([a, b]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual([a, b]);
});

it("updates by stable ID without duplicating or losing the other account", () => {
  const path = registry();
  saveAccountProfiles(path, [a, b]);
  expect(saveAccountProfiles(path, [{ ...a, name: "Company" }])).toEqual([{ ...a, name: "Company" }, b]);
});

it("validates the complete incoming batch before changing the registry", () => {
  const path = registry();
  saveAccountProfiles(path, [a]);
  const before = readFileSync(path, "utf8");
  expect(() => saveAccountProfiles(path, [b, { ...a, configDir: "relative" }])).toThrow();
  expect(readFileSync(path, "utf8")).toBe(before);
});

it("preserves a damaged registry instead of silently overwriting it", () => {
  const path = registry();
  writeFileSync(path, "damaged");
  expect(() => saveAccountProfiles(path, [a])).toThrow();
  expect(readFileSync(path, "utf8")).toBe("damaged");
});

it("migrates legacy invalid entries using the same filtering as the account reader", () => {
  const path = registry();
  writeFileSync(path, JSON.stringify([a, { id: "old", name: "Invalid", provider: "shell", configDir: null }]));
  expect(saveAccountProfiles(path, [b])).toEqual([a, b]);
});

it("does not persist extra fields such as credentials supplied across IPC", () => {
  const path = registry();
  saveAccountProfiles(path, [{ ...a, token: "fixture-only" }]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual([a]);
});
