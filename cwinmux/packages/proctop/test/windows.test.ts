import { describe, expect, it } from "vitest";
import {
  CpuTracker,
  WindowsProcSource,
  buildSurfaceTrees,
  parseCimProcessCsv,
  parseTasklistCsv,
} from "../src/index.js";

const CIM_FIXTURE = `"ProcessId","ParentProcessId","Name","WorkingSetSize","KernelModeTime","UserModeTime"
"1000","1","pwsh.exe","52428800","1000000","2000000"
"1200","1000","claude.exe","104857600","5000000","5000000"
"1300","1200","node.exe","31457280","500000","500000"
"9","0","idle","0","0","0"`;

const TASKLIST_FIXTURE = `"pwsh.exe","1000","Console","1","51,200 K"
"claude.exe","1200","Console","1","102,400 K"`;

describe("parseCimProcessCsv", () => {
  it("parses pid/ppid/name/rss/cpu from CIM CSV", () => {
    const procs = parseCimProcessCsv(CIM_FIXTURE);
    expect(procs).toHaveLength(4);
    const pwsh = procs.find((p) => p.pid === 1000)!;
    expect(pwsh.name).toBe("pwsh.exe");
    expect(pwsh.ppid).toBe(1);
    expect(pwsh.memoryBytes).toBe(52428800);
    expect(pwsh.cpuTotal).toBe(3000000);
  });
});

describe("parseTasklistCsv", () => {
  it("parses pid/name/rss (K→bytes), no ppid", () => {
    const procs = parseTasklistCsv(TASKLIST_FIXTURE);
    expect(procs).toHaveLength(2);
    expect(procs[0]).toMatchObject({ pid: 1000, name: "pwsh.exe", memoryBytes: 51200 * 1024, ppid: 0 });
    expect(procs[1]!.pid).toBe(1200);
  });
});

describe("WindowsProcSource + buildSurfaceTrees", () => {
  it("builds the pid tree under a surface's shell root from CIM output", async () => {
    const source = new WindowsProcSource({ exec: () => CIM_FIXTURE });
    const tracker = new CpuTracker();
    const trees = await buildSurfaceTrees({
      roots: [{ surfaceId: "surface:1", rootPid: 1000 }],
      source,
      tracker,
      now: 1000,
    });
    expect(trees).toHaveLength(1);
    const t = trees[0]!;
    expect(t.rootPid).toBe(1000);
    expect(t.processCount).toBe(3); // pwsh -> claude -> node
    // first sample → 0% cpu
    expect(t.cpuPercent).toBe(0);
    expect(t.memoryBytes).toBe(52428800 + 104857600 + 31457280);
    const root = t.processes[0]!;
    expect(root.pid).toBe(1000);
    expect(root.children[0]!.pid).toBe(1200);
    expect(root.children[0]!.children[0]!.pid).toBe(1300);
  });

  it("computes CPU% from a second sample delta", async () => {
    const tracker = new CpuTracker();
    const src1 = new WindowsProcSource({ exec: () => CIM_FIXTURE });
    await buildSurfaceTrees({ roots: [{ surfaceId: "s", rootPid: 1000 }], source: src1, tracker, now: 0 });
    // pwsh total goes 3,000,000 → 7,000,000 (Δ 4,000,000 100-ns units = 0.4s CPU)
    // over 1 real second → 40%.
    const bumped = CIM_FIXTURE.replace('"1000000","2000000"', '"3000000","4000000"');
    const src2 = new WindowsProcSource({ exec: () => bumped });
    const trees = await buildSurfaceTrees({
      roots: [{ surfaceId: "s", rootPid: 1000 }],
      source: src2,
      tracker,
      now: 1000,
    });
    expect(trees[0]!.processes[0]!.cpuPercent).toBeCloseTo(40, 0);
  });

  it("returns an empty tree for a surface with no live pid", async () => {
    const source = new WindowsProcSource({ exec: () => CIM_FIXTURE });
    const trees = await buildSurfaceTrees({
      roots: [{ surfaceId: "dead", rootPid: null }],
      source,
      tracker: new CpuTracker(),
    });
    expect(trees[0]).toMatchObject({ rootPid: null, processCount: 0, processes: [] });
  });
});
