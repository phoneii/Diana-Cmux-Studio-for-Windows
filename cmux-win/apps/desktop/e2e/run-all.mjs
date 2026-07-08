// run-all.mjs — tiny sequential runner for the e2e suites (smoke → m1..m6).
// Each suite is its own process so a crash in one can't mask the other;
// output streams through. Exits nonzero if any suite fails.
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const suites = [
  "smoke.e2e.mjs",
  "m1.e2e.mjs",
  "m2.e2e.mjs",
  "m2p2.e2e.mjs",
  "m3a.e2e.mjs",
  "m3b.e2e.mjs",
  "m4.e2e.mjs",
  "m5.e2e.mjs",
  "m6.e2e.mjs",
  "m7.e2e.mjs",
  "m8.e2e.mjs",
  "m9.e2e.mjs",
];

let failed = 0;
for (const suite of suites) {
  console.log(`\n========== e2e suite: ${suite} ==========\n`);
  const r = spawnSync(process.execPath, [join(__dirname, suite)], {
    stdio: "inherit",
    env: process.env,
  });
  if (r.status !== 0) {
    failed += 1;
    console.error(`\n[e2e] suite FAILED: ${suite} (exit ${r.status})`);
  } else {
    console.log(`\n[e2e] suite passed: ${suite}`);
  }
}

console.log(`\n[e2e] ${suites.length - failed}/${suites.length} suites passed`);
process.exit(failed > 0 ? 1 : 0);
