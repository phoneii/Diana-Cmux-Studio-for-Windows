/**
 * Task-manager panel (M9) — the "Tasks" tab of the right sidebar (cmux
 * CmuxTaskManagerView, on Windows). Lists workspaces → surfaces → the process
 * tree under each surface's shell, with CPU%/mem columns and a kill button
 * (whole-surface tree-kill, or a single child pid). Polls `top:get` every 2s
 * WHILE MOUNTED (the tab is only mounted when visible), so it never samples in
 * the background — the perf contract.
 */
import { memo, useEffect, useState } from "react";
import type { TopProcess, TopSnapshot, TopSurface } from "../shared/ipc";

const POLL_MS = 2_000;

function fmtMem(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 ** 3)).toFixed(1)}G`;
  return `${(bytes / (1024 * 1024)).toFixed(0)}M`;
}

function ProcRow({ proc, depth }: { proc: TopProcess; depth: number }) {
  const kill = (): void => void window.cwinmux.killTop({ pid: proc.pid });
  return (
    <>
      <div className="tm-row proc" data-pid={proc.pid} style={{ paddingLeft: 10 + depth * 12 }}>
        <span className="tm-name" title={`${proc.name} (${proc.pid})`}>
          {proc.name} <span className="tm-pid">{proc.pid}</span>
        </span>
        <span className="tm-cpu">{proc.cpuPercent.toFixed(1)}%</span>
        <span className="tm-mem">{fmtMem(proc.memoryBytes)}</span>
        <button type="button" className="tm-kill" title="Kill process" onClick={kill}>
          ✕
        </button>
      </div>
      {proc.children.map((c) => (
        <ProcRow key={c.pid} proc={c} depth={depth + 1} />
      ))}
    </>
  );
}

function SurfaceRow({ surface }: { surface: TopSurface }) {
  const [open, setOpen] = useState(true);
  const killSurface = (): void => void window.cwinmux.killTop({ surfaceId: surface.surfaceId });
  return (
    <div className="tm-surface" data-surface-id={surface.surfaceId}>
      <div className="tm-row surface">
        <button type="button" className="tm-twisty" onClick={() => setOpen((v) => !v)} aria-hidden>
          {open ? "▾" : "▸"}
        </button>
        <span className="tm-name" title={surface.title}>
          {surface.title} <span className="tm-pid">{surface.shell}</span>
        </span>
        <span className="tm-cpu">{surface.cpuPercent.toFixed(1)}%</span>
        <span className="tm-mem">{fmtMem(surface.memoryBytes)}</span>
        <button type="button" className="tm-kill" title="Kill surface (tree)" onClick={killSurface}>
          ✕
        </button>
      </div>
      {open && surface.processes.map((p) => <ProcRow key={p.pid} proc={p} depth={1} />)}
    </div>
  );
}

function TaskManagerPanelImpl() {
  const [snapshot, setSnapshot] = useState<TopSnapshot | null>(null);

  useEffect(() => {
    let alive = true;
    const poll = (): void => {
      void window.cwinmux
        .getTop()
        .then((s) => {
          if (alive) setSnapshot(s);
        })
        .catch(() => {});
    };
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <div className="tm-panel" data-testid="task-manager">
      <div className="tm-header">
        <span className="tm-title">Task Manager</span>
        {snapshot && (
          <span className="tm-totals">
            {snapshot.totals.cpuPercent.toFixed(1)}% · {fmtMem(snapshot.totals.memoryBytes)} ·{" "}
            {snapshot.totals.processCount} proc
          </span>
        )}
      </div>
      <div className="tm-cols">
        <span className="tm-name">Name</span>
        <span className="tm-cpu">CPU</span>
        <span className="tm-mem">Mem</span>
        <span className="tm-kill" />
      </div>
      <div className="tm-list">
        {snapshot === null ? (
          <div className="tm-empty">Sampling…</div>
        ) : snapshot.workspaces.length === 0 ? (
          <div className="tm-empty">No processes</div>
        ) : (
          snapshot.workspaces.map((ws) => (
            <div key={ws.workspaceId} className="tm-workspace">
              <div className="tm-ws-title">{ws.title}</div>
              {ws.surfaces.map((s) => (
                <SurfaceRow key={s.surfaceId} surface={s} />
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export const TaskManagerPanel = memo(TaskManagerPanelImpl);
