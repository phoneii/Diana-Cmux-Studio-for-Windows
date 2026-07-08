import { describe, it, expect } from "vitest";
import { DEFAULT_WSL_ENV_VARS, buildWslEnv } from "../src/lib/wslenv.js";

describe("wslenv", () => {
  it("builds the default identity recipe as NAME/flag entries joined by ':'", () => {
    const out = buildWslEnv(undefined);
    expect(out).toBe(
      "CWINMUX/u:CWINMUX_SURFACE_ID/u:CMUX_SURFACE_ID/u:CWINMUX_WORKSPACE_ID/u:CMUX_WORKSPACE_ID/u:CWINMUX_CLI/up:CWINMUX_PIPE/u:CWINMUX_PIPE_TOKEN/u:CWINMUX_INTEGRATION/u:CWINMUX_SOCKET_PATH/up:CMUX_SOCKET_PATH/up",
    );
  });

  it("path-translates the relay socket path vars into WSL (/up)", () => {
    const out = buildWslEnv(undefined);
    expect(out).toContain("CMUX_SOCKET_PATH/up");
    expect(out).toContain("CWINMUX_SOCKET_PATH/up");
  });

  it("forwards both CWINMUX and CMUX surface-id identity vars", () => {
    const out = buildWslEnv(undefined);
    expect(out).toContain("CWINMUX_SURFACE_ID/u");
    expect(out).toContain("CMUX_SURFACE_ID/u");
  });

  it("uses /up (pass-through + path translate) for the CLI path var", () => {
    expect(buildWslEnv(undefined)).toContain("CWINMUX_CLI/up");
  });

  it("prepends an existing WSLENV so it is never clobbered", () => {
    const out = buildWslEnv("FOO/u:BAR/p");
    expect(out.startsWith("FOO/u:BAR/p:")).toBe(true);
    expect(out).toContain("CWINMUX/u");
  });

  it("trims a whitespace-only existing WSLENV to just our entries", () => {
    expect(buildWslEnv("   ")).toBe(buildWslEnv(undefined));
    expect(buildWslEnv("")).toBe(buildWslEnv(undefined));
  });

  it("honors a custom var list", () => {
    const out = buildWslEnv(undefined, [
      { name: "A", flag: "u" },
      { name: "B", flag: "up" },
    ]);
    expect(out).toBe("A/u:B/up");
  });

  it("DEFAULT_WSL_ENV_VARS contains the identity essentials", () => {
    const names = DEFAULT_WSL_ENV_VARS.map((v) => v.name);
    expect(names).toContain("CWINMUX_SURFACE_ID");
    expect(names).toContain("CMUX_SURFACE_ID");
  });
});
