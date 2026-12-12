import assert from "node:assert/strict";
import test from "node:test";
import { newestFirst } from "./build-order.mjs";

test("beta numbers sort as numbers and a release beats its betas", () => {
  assert.deepEqual(newestFirst(["0.3.0-beta.8", "0.2.0", "0.3.0-beta.13", "0.3.0", "win-unpacked", "swap.ps1"]),
    ["0.3.0", "0.3.0-beta.13", "0.3.0-beta.8", "0.2.0"]);
});
