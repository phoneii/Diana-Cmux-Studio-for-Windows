/**
 * @cmux-win/proctop — pure per-surface process-tree sampling for the task manager
 * and `cmux-win top`. Linux reads /proc (real, e2e-able); Windows parses injected
 * exec output (fixture-tested). No Electron, no app state — surface→rootPid maps
 * come from the SessionHost, everything else is derived here.
 */
export type { RawProc, ProcNode, ProcSource, SurfaceProcTree } from "./types.js";
export { CpuTracker } from "./cpu-tracker.js";
export { LinuxProcSource, parseProcStat } from "./linux.js";
export {
  WindowsProcSource,
  WINDOWS_TICKS_PER_SECOND,
  parseCimProcessCsv,
  parseTasklistCsv,
  parseCsv,
  type WindowsSourceOptions,
} from "./windows.js";
export { buildSurfaceTrees, type BuildOptions } from "./snapshot.js";
