#!/usr/bin/env node
// Regenerates KEYBINDINGS.md from the built package data. Run `npm run doc`.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const { renderKeybindingsDoc } = await import("../dist/index.js");

const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
const target = join(packageDir, "KEYBINDINGS.md");
writeFileSync(target, renderKeybindingsDoc());
console.log(`wrote ${target}`);
