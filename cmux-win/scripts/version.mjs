#!/usr/bin/env node
// cmux-win version bump. The one source of the version is apps/desktop/package.json;
// the root package.json and package-lock.json are kept in step.
//
//   npm run version:beta     0.2.0 -> 0.3.0-beta.1, 0.3.0-beta.1 -> 0.3.0-beta.2
//   npm run version:release  0.3.0-beta.2 -> 0.3.0
//
// Release tag: cmux-win-v<version>. Builds land in dist/<version>/.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;

/** The next version for a bump kind ("beta" | "release"). */
export function nextVersion(current, kind) {
  const m = SEMVER.exec(current);
  if (!m) throw new Error(`Not a cmux-win version: ${current}`);
  const [major, minor, patch, beta] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? null : Number(m[4])];
  if (kind === "beta") return beta === null ? `${major}.${minor + 1}.0-beta.1` : `${major}.${minor}.${patch}-beta.${beta + 1}`;
  if (kind === "release") {
    if (beta === null) throw new Error(`${current} is already a release; run version:beta first`);
    return `${major}.${minor}.${patch}`;
  }
  throw new Error(`Unknown bump: ${kind} (use beta or release)`);
}

function setJson(path, edit) {
  const raw = readFileSync(path, "utf8");
  const data = JSON.parse(raw);
  edit(data);
  writeFileSync(path, JSON.stringify(data, null, 2) + (raw.endsWith("\n") ? "\n" : ""));
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const desktop = join(root, "apps", "desktop", "package.json");
  const current = JSON.parse(readFileSync(desktop, "utf8")).version;
  const next = nextVersion(current, process.argv[2]);
  setJson(desktop, (d) => { d.version = next; });
  setJson(join(root, "package.json"), (d) => { d.version = next; });
  setJson(join(root, "package-lock.json"), (d) => {
    d.version = next;
    if (d.packages?.[""]) d.packages[""].version = next;
    if (d.packages?.["apps/desktop"]) d.packages["apps/desktop"].version = next;
  });
  console.log(`cmux-win ${current} -> ${next}  (build: dist/${next}/, tag: cmux-win-v${next})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
