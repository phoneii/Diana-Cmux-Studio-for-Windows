# DIANA Phase 1 performance baseline

Date: 2026-11-24 (Asia/Bangkok)

Host: Windows 11 x64, Ryzen 7 3750H (4 cores / 8 logical processors), 13.9 GB RAM, GTX 1650 + Vega 10. Both applications were warm-cache, single-run measurements on the same host. Values are baselines, not statistical benchmarks.

## Six idle PowerShell terminals

| Metric | DIANA packaged baseline | Windows Terminal 1.25.3131.0 |
| --- | ---: | ---: |
| Time to six terminal processes | 3,773 ms | 1,745 ms |
| Whole process-tree working set | 1,043,922,944 B (995.6 MiB) | 656,769,024 B (626.4 MiB) |
| Whole process-tree idle CPU (2 s sample) | 1.38% | 0.00% |
| Process count | 16 | 13 |
| Shape | 4 Electron + 6 OpenConsole + 6 PowerShell | 1 WindowsTerminal + 6 OpenConsole + 6 PowerShell |

DIANA used about 1.59 times the working set and took about 2.16 times as long to reach six ready terminal processes in this run. This is material on a 13.9 GB machine, but the app remained responsive during native Claude/Codex/Hermes TUI smoke testing.

## DIANA control-plane details

- Warm startup to named-pipe readiness was 368-774 ms across observed runs.
- A ten-sample cold CLI `ping` (new Node process per sample) was 152.8-198.1 ms, average 171.3 ms. This includes CLI process startup and is not terminal keystroke latency.
- Six PowerShell processes alone used 521,728,000 B (497.6 MiB); the remaining working set belonged to Electron and console-host processes.
- Three concurrent native agents plus the base terminal produced 9 terminal-tree processes and used 701,521,920 B (669.0 MiB), excluding the Electron tree.

## Decision impact

Keep the Electron/cmux-win base for the pilot because it already satisfies the native-agent visibility and control requirements. Do not claim performance parity with Windows Terminal. Reassess `cmux-for-windows` before broad rollout if profiling cannot reduce the six-terminal whole-tree baseline below roughly 1 GB or if interactive latency becomes visible under real agent load.

The next performance pass should collect at least five cold/warm runs, renderer/GPU breakdown, keystroke-to-paint latency and 10-terminal agent workloads before setting a release SLA.

