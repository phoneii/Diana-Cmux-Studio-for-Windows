import { useState } from "react";
import { useAgentStore } from "./store/agentStore";
import { useWorkspaceStore } from "./store/workspaceStore";
import { useDianaStore } from "./diana-state";
import { AgentLauncher } from "./AgentLauncher";
import { getPane } from "./pane-registry";
import { startAgent } from "./agent-launch";
import { chatAccountName, resolveSurfaceProfile } from "./account-form";
import { cleanPaneName, paneName } from "./pane-name";
import { PANE_MIME, usePaneDrag } from "./PaneDropOverlay";
import { PaneImages } from "./ImageTray";
import { AccountSwitch } from "./AccountSwitch";
import { closePane } from "./pane-close";
import { CloseIcon, MaximizeIcon, PlayIcon, RestoreIcon, ReturnShellIcon } from "./icons";
import type { AgentStatus } from "../shared/ipc";

function statusLabel(status: AgentStatus): string {
  if (status === "running") return "Working";
  if (status === "awaiting-input") return "Waiting for input";
  return "Idle";
}

function toneFor(agentId: string | null, name: string): string {
  const key = `${agentId ?? ""} ${name}`.toLowerCase();
  if (key.includes("hermes")) return "hermes";
  if (key.includes("claude")) return "claude";
  if (key.includes("codex")) return "codex";
  if (key.includes("qwen")) return "qwen";
  return "terminal";
}

export function TerminalPaneHeader({ surfaceId, workspaceId }: { surfaceId: string; workspaceId: string }) {
  const [launcher, setLauncher] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const surface = useWorkspaceStore((s) => s.surfaces[surfaceId] ?? null);
  const agent = useAgentStore((s) => s.view.surfaces[surfaceId] ?? null);
  const launched = useDianaStore((s) => s.launched[surfaceId] ?? null);
  const returned = useDianaStore((s) => s.shellReturned[surfaceId] ?? false);
  const zoomed = useDianaStore((s) => s.zoomedSurface === surfaceId);
  const account = useDianaStore((s) => chatAccountName(agent?.chat, s.profiles));
  const name = surface?.diana?.label || agent?.agentName?.trim() || surface?.title?.trim() || "PowerShell";
  const tone = surface?.diana?.provider ?? toneFor(agent?.agentId ?? null, name);
  const shown = paneName({ name: surface?.name ?? null, title: surface?.title ?? null, label: account ?? surface?.diana?.label ?? null, agentName: agent?.agentName ?? null, role: surface?.diana?.role ?? null });
  const saveName = (value: string) => {
    useWorkspaceStore.getState().setSurfaceName(surfaceId, cleanPaneName(value) || null);
    setEditing(null);
  };
  const identified = !returned && Boolean(agent?.agentId || agent?.agentName);
  const status = identified && agent ? statusLabel(agent.status) : launched ? "เปิด CLI แล้ว · ดู terminal" : returned ? "กลับสู่ shell" : "ยังไม่เริ่ม";
  // The account picker replaces the account text in the title, so it is not shown twice.
  const profiles = useDianaStore((s) => s.profiles);
  const switchable = identified && account !== null && profiles.filter((p) => p.provider === "claude").length > 1;
  const title = switchable && shown.title === account ? agent?.agentName?.trim() || "Claude" : shown.title;
  const sub = switchable && shown.sub === account ? null : shown.sub;

  return (
    <>
      <div className={`diana-pane-header tone-${tone}`} data-testid="diana-pane-header">
        <span className="diana-pane-grip" draggable aria-label={`Move ${name} pane`} title="ลากเพื่อย้ายช่อง: กลางช่อง = สลับ, ขอบ = แบ่งข้าง, ขอบจอ = เต็มด้าน"
          onDragStart={(e) => {
            e.dataTransfer.setData(PANE_MIME, surfaceId);
            e.dataTransfer.effectAllowed = "move";
            // Changing the DOM inside dragstart cancels the drag in Chromium: show the overlay a tick later.
            setTimeout(() => usePaneDrag.getState().set({ surfaceId, workspaceId }), 0);
          }}
          onDragEnd={() => usePaneDrag.getState().set(null)}>⠿</span>
        {editing !== null
          ? <input className="diana-pane-rename" aria-label="Pane name" autoFocus value={editing} maxLength={60} placeholder="ชื่อช่อง (ว่าง = ตั้งตามเรื่องที่คุยอัตโนมัติ)"
              onChange={(e) => setEditing(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") saveName(editing); else if (e.key === "Escape") setEditing(null); e.stopPropagation(); }}
              onBlur={() => saveName(editing)} />
          : <span className="diana-pane-title" title={`${shown.title} — ดับเบิลคลิกเพื่อเปลี่ยนชื่อ`} onDoubleClick={() => setEditing(surface?.name ?? shown.title)}>{title}{sub && <small> · {sub}</small>}</span>}
        {switchable && account && <AccountSwitch surfaceId={surfaceId} account={account} running={agent?.status === "running"} profiles={profiles} />}
        {agent?.waitingMessages ? <span className="diana-pane-note diana-pane-waiting" role="status" title="ข้อความจาก AI ช่องอื่นรอส่งอยู่ จะส่งเองเมื่อคุณกด Enter หรือลบข้อความที่พิมพ์ค้าง แล้วไม่พิมพ์ต่อ 5 วินาที">✉ รอส่ง {agent.waitingMessages}</span> : null}
        {agent?.note && <span className="diana-pane-note" title={`${agent.note} — บันทึกอยู่ใน %APPDATA%/DIANA/limit-failover.log`}>{agent.note}</span>}
        <PaneImages surfaceId={surfaceId} />
        <span className="diana-pane-status">{surface?.diana?.provider ? status : "Shell"}</span>
        {!identified && !launched && <button type="button" className="pane-start" aria-label={`Start ${name}`} onClick={() => setLauncher(true)}><PlayIcon />เริ่ม</button>}
        {!identified && !launched && surface?.diana?.resumeSessionId && surface.diana.resumeProvider && <button type="button" className="pane-start" aria-label={`Resume ${name}`} onClick={() => {
          const profiles = useDianaStore.getState().profiles;
          const profile = resolveSurfaceProfile(surface, profiles);
          if (!profile) return;
          try { startAgent(surfaceId, profile, surface.diana?.resumeSessionId ?? undefined); }
          catch (error) { useDianaStore.getState().setError(error instanceof Error ? error.message : "Resume failed."); }
        }}>Resume</button>}
        {(identified || launched) && <button type="button" title="Send Ctrl+C to this terminal" onClick={() => { window.cwinmux.write(surfaceId, "\x03"); getPane(surfaceId)?.focus(); }}>Ctrl+C</button>}
        {(identified || launched) && <button type="button" aria-label="Re-arm agent launcher" title="ออกจาก CLI และกลับสู่ shell แล้ว" onClick={() => {
          if (window.confirm("ใช้ปุ่มนี้เมื่อออกจาก CLI และเห็น prompt ของ PowerShell / shell แล้วเท่านั้น ต้องการเปิดปุ่มเริ่ม agent อีกครั้ง?")) useDianaStore.getState().markShellReturned(surfaceId);
        }}><ReturnShellIcon /></button>}
        <button type="button" aria-label={zoomed ? "Restore all panes" : `Maximize ${name}`} title={zoomed ? "Restore all panes" : "Maximize pane"} onClick={() => useDianaStore.getState().setZoom(zoomed ? null : surfaceId)}>{zoomed ? <RestoreIcon /> : <MaximizeIcon />}</button>
        <button type="button" aria-label={`Close ${name} pane`} title="Close pane (stops its terminal process)" className="pane-close" onClick={() => {
          if ((identified || launched) && !window.confirm("ปิด terminal นี้และหยุด process ที่กำลังทำงาน?")) return;
          closePane(surfaceId);
        }}><CloseIcon /></button>
      </div>
      {launcher && <AgentLauncher surfaceId={surfaceId} onClose={() => setLauncher(false)} />}
    </>
  );
}
