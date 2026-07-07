import { describe, it, expect } from "vitest";
import { buildSpawnEnv, cleanProcessEnv } from "../src/lib/identity.js";

describe("buildSpawnEnv", () => {
  it("stamps both CWINMUX and CMUX surface-id identity vars", () => {
    const env = buildSpawnEnv({}, undefined, "surf-123");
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
    const env = buildSpawnEnv({}, { CMUX_SURFACE_ID: "hijack", CWINMUX: "0" }, "real");
    expect(env.CMUX_SURFACE_ID).toBe("real");
    expect(env.CWINMUX).toBe("1");
  });

  it("tolerates undefined spec env", () => {
    expect(() => buildSpawnEnv({}, undefined, "s")).not.toThrow();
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
