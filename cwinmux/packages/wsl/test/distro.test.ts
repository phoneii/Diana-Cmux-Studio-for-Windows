import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeWslOutput } from "../src/output.js";
import {
  buildListDistrosCommand,
  buildStatusCommand,
  parseDefaultDistroFromStatus,
  parseDistroList,
} from "../src/distro.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const decodeFixture = (name: string) => decodeWslOutput(readFileSync(join(fixtures, name)));

describe("command builders", () => {
  it("builds `wsl.exe -l -v`", () => {
    expect(buildListDistrosCommand()).toEqual({ file: "wsl.exe", args: ["-l", "-v"] });
  });
  it("builds `wsl.exe --status`", () => {
    expect(buildStatusCommand()).toEqual({ file: "wsl.exe", args: ["--status"] });
  });
});

describe("parseDistroList (English)", () => {
  const distros = parseDistroList(decodeFixture("list-en.utf16le.bin"));

  it("parses every data row (header skipped)", () => {
    expect(distros.map((d) => d.name)).toEqual(["Ubuntu", "Debian", "kali-linux"]);
  });
  it("marks the `*` distro as default", () => {
    expect(distros.find((d) => d.isDefault)?.name).toBe("Ubuntu");
    expect(distros.filter((d) => d.isDefault)).toHaveLength(1);
  });
  it("normalizes state + version", () => {
    expect(distros[0]).toMatchObject({ name: "Ubuntu", state: "Running", version: 2 });
    expect(distros[1]).toMatchObject({ name: "Debian", state: "Stopped", version: 2 });
    expect(distros[2]).toMatchObject({ name: "kali-linux", state: "Stopped", version: 1 });
  });
});

describe("parseDistroList (localized header + state)", () => {
  const distros = parseDistroList(decodeFixture("list-de.utf16le.bin"));

  it("parses positionally despite a localized header/state", () => {
    expect(distros.map((d) => d.name)).toEqual(["Ubuntu-22.04", "Debian"]);
    expect(distros[0]).toMatchObject({ name: "Ubuntu-22.04", version: 2, isDefault: true });
  });
  it("keeps the raw (localized) state token", () => {
    // "Wird ausgeführt" collapses to the trailing token in a positional parse;
    // the point is the row still parses and the version/name are correct.
    expect(distros[0]?.version).toBe(2);
    expect(distros[1]?.stateRaw).toBe("Beendet");
    expect(distros[1]?.state).toBe("Stopped");
  });
});

describe("parseDistroList edge cases", () => {
  it("returns [] for empty / header-only output", () => {
    expect(parseDistroList("")).toEqual([]);
    expect(parseDistroList("  NAME   STATE   VERSION\n")).toEqual([]);
  });
  it("skips rows without a trailing integer version", () => {
    const text = "NAME STATE VERSION\n  Ubuntu Running x\n  Debian Stopped 2\n";
    expect(parseDistroList(text).map((d) => d.name)).toEqual(["Debian"]);
  });
});

describe("parseDefaultDistroFromStatus", () => {
  it("extracts the default distro name", () => {
    expect(parseDefaultDistroFromStatus(decodeFixture("status-en.utf16le.bin"))).toBe("Ubuntu");
  });
  it("returns null when nothing matches", () => {
    expect(parseDefaultDistroFromStatus("")).toBeNull();
  });
});
