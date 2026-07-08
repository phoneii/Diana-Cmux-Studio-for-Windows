/**
 * Windows process source. Native Windows has no /proc, so we shell out and parse
 * the output. Both the enumeration commands and the CPU sampler are injected as
 * an `exec(command) => string` function so this is fully fixture-testable on the
 * Linux dev loop (the real wiring passes a child_process runner).
 *
 * Preferred source is `Get-CimInstance Win32_Process` (rich: PID, ParentPID,
 * Name, WorkingSetSize, and KernelModeTime+UserModeTime for CPU in 100-ns
 * units). `tasklist /fo csv` is a fallback for PID/name/mem when PowerShell is
 * unavailable (no ppid there — the tree degrades to a flat list under the root).
 */
import type { ProcSource, RawProc } from "./types.js";

/** 100-ns intervals per second — the unit of Win32_Process CPU times. */
export const WINDOWS_TICKS_PER_SECOND = 10_000_000;

/**
 * Parse `Get-CimInstance Win32_Process | Select ProcessId,ParentProcessId,Name,
 * WorkingSetSize,KernelModeTime,UserModeTime | ConvertTo-Csv -NoTypeInformation`.
 * Header row + quoted CSV values. Missing/blank CPU columns → cpuTotal undefined.
 */
export function parseCimProcessCsv(output: string): RawProc[] {
  const rows = parseCsv(output);
  if (rows.length < 2) return [];
  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const col = (name: string): number => header.indexOf(name);
  const iPid = col("processid");
  const iPpid = col("parentprocessid");
  const iName = col("name");
  const iWs = col("workingsetsize");
  const iKernel = col("kernelmodetime");
  const iUser = col("usermodetime");
  if (iPid < 0) return [];
  const out: RawProc[] = [];
  for (let r = 1; r < rows.length; r += 1) {
    const cells = rows[r]!;
    const pid = Number(cells[iPid]);
    if (!Number.isFinite(pid)) continue;
    const ppid = iPpid >= 0 ? Number(cells[iPpid]) : 0;
    const name = iName >= 0 ? (cells[iName] ?? "").trim() : "";
    const memoryBytes = iWs >= 0 ? Number(cells[iWs]) || 0 : 0;
    const kernel = iKernel >= 0 ? Number(cells[iKernel]) : NaN;
    const user = iUser >= 0 ? Number(cells[iUser]) : NaN;
    const cpuTotal = Number.isFinite(kernel) && Number.isFinite(user) ? kernel + user : undefined;
    out.push({
      pid,
      ppid: Number.isFinite(ppid) ? ppid : 0,
      name,
      memoryBytes,
      ...(cpuTotal !== undefined ? { cpuTotal } : {}),
    });
  }
  return out;
}

/**
 * Parse `tasklist /fo csv /nh` rows: "Image Name","PID","Session Name",
 * "Session#","Mem Usage". Mem Usage is like "12,345 K". No ppid available.
 */
export function parseTasklistCsv(output: string): RawProc[] {
  const rows = parseCsv(output);
  const out: RawProc[] = [];
  for (const cells of rows) {
    if (cells.length < 5) continue;
    const name = (cells[0] ?? "").trim();
    const pid = Number((cells[1] ?? "").trim());
    if (!Number.isFinite(pid)) continue; // skips a stray header row too
    const memKb = Number((cells[4] ?? "").replace(/[^\d]/g, ""));
    out.push({ pid, ppid: 0, name, memoryBytes: Number.isFinite(memKb) ? memKb * 1024 : 0 });
  }
  return out;
}

/** Minimal RFC-4180-ish CSV parser (quoted fields, doubled-quote escapes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (field.length > 0 || row.length > 0) {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      }
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface WindowsSourceOptions {
  /** Runs a shell command and returns its stdout. Injected (child_process in prod). */
  exec: (command: string) => string;
  /** Force the tasklist fallback (skip CIM). Default false. */
  useTasklist?: boolean;
}

const CIM_COMMAND =
  "Get-CimInstance Win32_Process | " +
  "Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime | " +
  "ConvertTo-Csv -NoTypeInformation";

export class WindowsProcSource implements ProcSource {
  readonly ticksPerSecond = WINDOWS_TICKS_PER_SECOND;

  constructor(private readonly options: WindowsSourceOptions) {}

  readAll(): RawProc[] {
    if (!this.options.useTasklist) {
      try {
        const out = this.options.exec(`powershell -NoProfile -NonInteractive -Command "${CIM_COMMAND}"`);
        const procs = parseCimProcessCsv(out);
        if (procs.length > 0) return procs;
      } catch {
        /* fall through to tasklist */
      }
    }
    try {
      return parseTasklistCsv(this.options.exec("tasklist /fo csv /nh"));
    } catch {
      return [];
    }
  }
}
