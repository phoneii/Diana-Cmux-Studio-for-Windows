import { describe, it, expect } from "vitest";
import { buildSpawnEnv, cleanProcessEnv } from "../src/lib/identity.js";

describe("buildSpawnEnv", () => {
  it("stamps both CWINMUX and CMUX surface-id identity vars", () => {
    const env = buildSpawnEnv({}, undefined, "surf-123");
    expect(env.TERM).toBe("xterm-256color");
    expect(env.COLORTERM).toBe("truecolor");
    expect(env.CWINMUX).toBe("1");
    expect(env.CWINMUX_SURFACE_ID).toBe("surf-123");
    expect(env.CMUX_SURFACE_ID).toBe("surf-123");
  });

  it("merges base env then spec env", () => {
    const env = buildSpawnEnv({ BASE: "1", SHARED: "base" }, { SHARED: "spec", EXTRA: "x" }, "s");
    expect(env.BASE).toBe("1");
    expect(env.SHARED).toBe("spec"); // spec overrides base
    expect(env.EXTRA).toBe("x");
  });

  it("identity vars win over a spec that tries to shadow them", () => {
    const env = buildSpawnEnv(
      { TERM: "dumb" },
      { TERM: "dumb", COLORTERM: "0", CMUX_SURFACE_ID: "hijack", CWINMUX: "0" },
      "real",
    );
    expect(env.TERM).toBe("xterm-256color");
    expect(env.COLORTERM).toBe("truecolor");
    expect(env.CMUX_SURFACE_ID).toBe("real");
    expect(env.CWINMUX).toBe("1");
  });

  it("tolerates undefined spec env", () => {
    expect(() => buildSpawnEnv({}, undefined, "s")).not.toThrow();
  });

  it("drops automation-only flags without changing the parent or explicit overrides", () => {
    const base = { NO_COLOR: "1", ELECTRON_RUN_AS_NODE: "1", PATH: "native-path" };
    const env = buildSpawnEnv(base, undefined, "s");
    expect(env).not.toHaveProperty("NO_COLOR");
    expect(env).not.toHaveProperty("ELECTRON_RUN_AS_NODE");
    expect(base.NO_COLOR).toBe("1");
    expect(env.PATH).toBe("native-path");
    expect(buildSpawnEnv(base, { NO_COLOR: "1" }, "s").NO_COLOR).toBe("1");
  });
});

describe("cleanProcessEnv", () => {
  it("drops undefined values", () => {
    const cleaned = cleanProcessEnv({ A: "1", B: undefined, C: "3" });
    expect(cleaned).toEqual({ A: "1", C: "3" });
  });

  it("returns a plain string record", () => {
    const cleaned = cleanProcessEnv({ X: "y" });
    for (const v of Object.values(cleaned)) expect(typeof v).toBe("string");
  });
});
