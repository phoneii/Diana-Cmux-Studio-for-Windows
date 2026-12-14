import { useCallback, useRef, useState } from "react";
import { clampAccountsHeight, loadAccountsHeight, loadExpanded, paneListOpen, saveAccountsHeight, saveExpanded } from "./sidebar-layout";
import { useWorkspaceStore, workspaceTitle } from "./store/workspaceStore";
import { useNotificationStore } from "./store/notificationStore";
import { useMetadataStore } from "./store/metadataStore";
import { useAgentStore } from "./store/agentStore";
import { collectSurfaces } from "./store/tree";
import { useDianaStore } from "./diana-state";
import { getPane } from "./pane-registry";
import { AccountsPanel } from "./AccountsPanel";
import { topActivity, useSurfaceActivity, type Activity } from "./project-activity";
import { useProjectReorder } from "./project-reorder";
import { BranchIcon, ChevronIcon, CloseIcon, FolderIcon, FolderPlusIcon, SearchIcon } from "./icons";
import { paneName } from "./pane-name";
import { chatAccountName } from "./account-form";

export function Sidebar() {
  const [search, setSearch] = useState("");
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const surfaces = useWorkspaceStore((s) => s.surfaces);
  const activeId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const agents = useAgentStore((s) => s.view.surfaces);
  const summaries = useNotificationStore((s) => s.view.workspaceSummaries);
  const metadata = useMetadataStore((s) => s.byWorkspace);
  const launched = useDianaStore((s) => s.launched);
  const profiles = useDianaStore((s) => s.profiles);
  const activity = useSurfaceActivity();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [announcement, setAnnouncement] = useState("");
  // One reorder path for drag and keyboard; disabled while a search filters the list.
  const moveProject = useCallback((from: number, to: number) => {
    const state = useWorkspaceStore.getState();
    const moved = state.workspaces[from];
    if (!moved || to < 0 || to >= state.workspaces.length || to === from) return;
    state.reorderWorkspace(from, to);
    setAnnouncement(`ย้าย ${workspaceTitle(moved, state.surfaces)} ไปลำดับที่ ${to + 1}`);
  }, []);
  const reorder = useProjectReorder(scrollRef, search === "", moveProject);
  const [expanded, setExpanded] = useState(loadExpanded);
  const toggleList = (id: string, open: boolean) => setExpanded((prev) => { const next = { ...prev, [id]: !open }; saveExpanded(next); return next; });
  const asideRef = useRef<HTMLElement>(null);
  const [accountsHeight, setAccountsHeight] = useState(loadAccountsHeight);
  const resizeAccounts = (height: number) => {
    const total = asideRef.current?.getBoundingClientRect().height ?? 0;
    const next = clampAccountsHeight(height, total);
    setAccountsHeight(next);
    return next;
  };
  const onSplitDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const handle = event.currentTarget;
    const bottom = asideRef.current?.getBoundingClientRect().bottom ?? 0;
    handle.setPointerCapture(event.pointerId);
    let last = accountsHeight ?? 0;
    const move = (ev: PointerEvent) => { last = resizeAccounts(bottom - ev.clientY); };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      if (last > 0) saveAccountsHeight(last);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };

  return (
    <aside className="sidebar" data-testid="sidebar" aria-label="Projects and accounts" ref={asideRef}>
      <div className="diana-sidebar-heading"><span>Projects</span><button type="button" aria-label="New project" title="New project (choose a folder)" onClick={() => useDianaStore.getState().setDialog("project")}><FolderPlusIcon /></button></div>
      <label className="project-search"><SearchIcon /><input aria-label="Search projects" placeholder="ค้นหาโปรเจกต์" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
      <div className={reorder.dragging === null ? "sidebar-scroll diana-project-scroll" : "sidebar-scroll diana-project-scroll reordering"} ref={scrollRef}>
        <span className="visually-hidden" aria-live="polite">{announcement}</span>
        {workspaces.filter((workspace) => workspaceTitle(workspace, surfaces).toLowerCase().includes(search.toLowerCase())).map((workspace, index) => {
          const title = workspaceTitle(workspace, surfaces);
          const active = workspace.id === activeId;
          const ids = collectSurfaces(workspace.tree);
          const branch = metadata[workspace.id]?.git?.branch;
          const unread = summaries[workspace.id]?.unread ?? 0;
          // Most important pane: waiting > working > done (unseen) > shell command.
          const top = topActivity(ids, activity);
          const open = paneListOpen(expanded, workspace.id, active, reorder.dragging !== null);
          return (
            <section key={workspace.id} data-project-index={index} className={`diana-project${active ? " active" : ""}${reorder.dragging === index ? " dragging" : ""}`}>
              <div className={active ? "sidebar-row active" : "sidebar-row"} data-workspace-id={workspace.id}>
                <button type="button" className={open ? "project-toggle open" : "project-toggle"} aria-expanded={open} aria-label={`${open ? "หุบ" : "แสดง"}รายการช่องของ ${title}`} title={open ? "หุบรายการช่อง" : `แสดงรายการช่อง (${ids.length})`} onClick={() => toggleList(workspace.id, open)}><ChevronIcon /></button>
                <button type="button" className="project-select" aria-current={active ? "page" : undefined} {...reorder.sourceProps(index)}
                  title={search === "" ? "ลากเพื่อย้ายลำดับ · Alt+↑/↓" : undefined}
                  aria-keyshortcuts={search === "" ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
                  onKeyDown={(event) => {
                    if (search !== "" || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                    event.preventDefault();
                    moveProject(index, index + (event.key === "ArrowUp" ? -1 : 1));
                  }}
                  onClick={() => {
                  useDianaStore.getState().setZoom(null);
                  const target = top?.surfaceId ?? workspace.focusedSurfaceId;
                  useWorkspaceStore.getState().selectWorkspace(workspace.id);
                  if (top) useWorkspaceStore.getState().focusSurface(workspace.id, target);
                  requestAnimationFrame(() => getPane(target)?.focus());
                }}>
                  {search === "" && <span className="project-grip" aria-hidden />}<ProjectStatusIcon activity={top?.activity ?? null} /><span className="project-select-label">{title}</span>{unread > 0 && <span className="project-unread">{unread}</span>}
                </button>
                <button type="button" className="project-close" aria-label={`Close ${title} project`} title="Close workspace; project files are never deleted" onClick={() => {
                  if (!window.confirm(`ปิด workspace “${title}” และ terminal ${ids.length} ช่อง? ไฟล์โปรเจกต์จะไม่ถูกลบ`)) return;
                  useDianaStore.getState().setZoom(null);
                  useWorkspaceStore.getState().closeWorkspace(workspace.id);
                }}><CloseIcon /></button>
              </div>
              {open && <div className="diana-agent-list">
                {ids.map((id) => {
                  const surface = surfaces[id];
                  const agent = agents[id];
                  const sleeping = agent?.sleeping ?? null;
                  const shown = sleeping ? { title: sleeping.pane, sub: sleeping.account } : paneName({ name: surface?.name ?? null, title: surface?.title ?? null, label: chatAccountName(agent?.chat, profiles) ?? surface?.diana?.label ?? null, agentName: agent?.agentName ?? null, role: null });
                  const name = shown.title;
                  const tone = surface?.diana?.provider ?? agent?.agentId ?? (sleeping ? "claude" : "terminal");
                  const rowActivity = sleeping ? "sleeping" : activity[id] ?? null;
                  const status = sleeping ? "พักอยู่ · กด Enter ในช่องเพื่อคุยต่อ" : rowActivity === "command" ? ACTIVITY_LABEL.command : agent?.agentId ? (rowActivity ? ACTIVITY_LABEL[rowActivity as Activity] : "Idle") : launched[id] ? "Native CLI เปิดแล้ว" : surface?.diana?.role || "Shell";
                  return <button type="button" key={id} className={workspace.focusedSurfaceId === id ? "diana-agent-row selected" : "diana-agent-row"} onClick={() => {
                    useDianaStore.getState().setZoom(null);
                    useWorkspaceStore.getState().selectWorkspace(workspace.id);
                    useWorkspaceStore.getState().focusSurface(workspace.id, id);
                    requestAnimationFrame(() => getPane(id)?.focus());
                  }}><i className={`diana-agent-dot tone-${tone}${rowActivity ? ` ${rowActivity}` : ""}`} aria-hidden /><span><strong className={`provider-text tone-${tone}`} title={name}>{name}</strong><small>{shown.sub ? `${shown.sub} · ${status}` : status}</small></span></button>;
                })}
                {branch && <span className="project-branch" title={branch}><BranchIcon /> {branch}</span>}
              </div>}
            </section>
          );
        })}
        {search && !workspaces.some((workspace) => workspaceTitle(workspace, surfaces).toLowerCase().includes(search.toLowerCase())) && <p className="sidebar-empty">ไม่พบโปรเจกต์ <button type="button" onClick={() => setSearch("")}>ล้างการค้นหา</button></p>}
        <button type="button" className="sidebar-add" aria-label="Add project workspace" onClick={() => useDianaStore.getState().setDialog("project")}><FolderPlusIcon /> เพิ่มโปรเจกต์</button>
      </div>
      <div className="sidebar-hsplit" role="separator" aria-orientation="horizontal" tabIndex={0}
        aria-label="ลากเพื่อปรับความสูงของ Projects และ Accounts" title="ลากขึ้นลงเพื่อปรับขนาด · ↑/↓"
        onPointerDown={onSplitDown}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const current = accountsHeight ?? asideRef.current?.querySelector<HTMLElement>(".diana-accounts")?.offsetHeight ?? 0;
          saveAccountsHeight(resizeAccounts(current + (event.key === "ArrowUp" ? 24 : -24)));
        }} />
      <AccountsPanel height={accountsHeight} />
    </aside>
  );
}

const ACTIVITY_LABEL: Record<Activity, string> = {
  waiting: "รอคำตอบ",
  working: "กำลังทำงาน",
  done: "ทำเสร็จแล้ว — ยังไม่ได้อ่าน",
  command: "คำสั่งกำลังรัน",
};

/** Folder icon, swapped for the project's most important AI state. */
function ProjectStatusIcon({ activity }: { activity: Activity | null }) {
  if (!activity) return <FolderIcon />;
  const label = activity === "command" ? ACTIVITY_LABEL.command : `AI ${ACTIVITY_LABEL[activity]}`;
  return <span className={`project-activity ${activity}`} role="img" aria-label={label} title={label}>{activity === "done" ? "✓" : null}</span>;
}
