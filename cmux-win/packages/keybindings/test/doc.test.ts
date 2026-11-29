import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderKeybindingsDoc } from "../src/index.js";

describe("KEYBINDINGS.md", () => {
  it("is in sync with the data (run `npm run doc` after changing defaults)", () => {
    const packageDir = dirname(dirname(fileURLToPath(import.meta.url)));
    const onDisk = readFileSync(join(packageDir, "KEYBINDINGS.md"), "utf8");
    expect(onDisk.replaceAll("\r\n", "\n")).toBe(renderKeybindingsDoc().replaceAll("\r\n", "\n"));
  });
});
