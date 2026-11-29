import { useEffect, useRef, useState, type DragEvent, type ReactElement } from "react";
import { fileName, IMAGE_FILE, useImageTray } from "./image-tray";
import { dropPaths, formatPathForShell } from "./image-input";
import { getInstance } from "./terminal-instance";
import { useWorkspaceStore } from "./store/workspaceStore";
import { CloseIcon } from "./icons";

const ImageIcon = (): ReactElement => (
  <svg className="ui-icon" width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
    <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.4" /><circle cx="5.6" cy="6.3" r="1.2" /><path d="m2.2 12 3.6-3.4 2.6 2.3 2.2-1.9 3.4 3" />
  </svg>
);

/** The pane a "send" goes to: the selected pane of the open project. */
function targetPane(): { id: string; shell: string | undefined } | null {
  const s = useWorkspaceStore.getState();
  const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
  const id = ws?.focusedSurfaceId;
  return id ? { id, shell: s.surfaces[id]?.shell } : null;
}

function sendPaths(paths: string[]): string | null {
  const target = targetPane();
  const inst = target ? getInstance(target.id) : undefined;
  if (!target || !inst) return "ยังไม่ได้เลือกช่อง terminal — คลิกช่องที่ต้องการก่อน";
  inst.term.paste(paths.map((p) => formatPathForShell(p, target.shell)).join(" ") + " ");
  inst.term.focus();
  return null;
}

function Thumb({ path }: { path: string }): ReactElement {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let live = true; void window.cwinmux.imageThumb(path).then((d) => { if (live) setSrc(d); }).catch(() => {}); return () => { live = false; }; }, [path]);
  return src ? <img className="image-tray-thumb" src={src} alt="" /> : <span className="image-tray-thumb missing" title="ไม่พบไฟล์">?</span>;
}

/** True while files are being dragged anywhere over the window. */
function useFileDrag(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let depth = 0;
    const files = (e: globalThis.DragEvent) => Boolean(e.dataTransfer?.types.includes("Files"));
    const enter = (e: globalThis.DragEvent) => { if (files(e)) { depth += 1; setOn(true); } };
    const leave = (e: globalThis.DragEvent) => { if (files(e)) { depth -= 1; if (depth <= 0) { depth = 0; setOn(false); } } };
    const end = () => { depth = 0; setOn(false); };
    window.addEventListener("dragenter", enter, true);
    window.addEventListener("dragleave", leave, true);
    window.addEventListener("drop", end, true);
    window.addEventListener("dragend", end, true);
    return () => {
      window.removeEventListener("dragenter", enter, true);
      window.removeEventListener("dragleave", leave, true);
      window.removeEventListener("drop", end, true);
      window.removeEventListener("dragend", end, true);
    };
  }, []);
  return on;
}

/** Floating image box, bottom right (owner 2026-11-29). */
export function ImageTray(): ReactElement {
  const { items, open, setOpen, add, remove, clear } = useImageTray();
  const [over, setOver] = useState(false);
  const fileDrag = useFileDrag();
  const [note, setNote] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const flash = (text: string | null) => { setNote(text); if (text) setTimeout(() => setNote((n) => (n === text ? null : n)), 3500); };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setOver(false);
    void dropPaths(Array.from(event.dataTransfer.files)).then((paths) => {
      const skipped = paths.filter((p) => !IMAGE_FILE.test(p)).length;
      const added = add(paths);
      setOpen(true);
      flash(added ? `เพิ่ม ${added} รูป${skipped ? ` · ข้าม ${skipped} ไฟล์ที่ไม่ใช่รูป` : ""}` : skipped ? "ไฟล์ที่ลากมาไม่ใช่รูป" : "รูปนี้อยู่ในกล่องแล้ว");
    }).catch((e: unknown) => flash(e instanceof Error ? e.message : "เพิ่มรูปไม่ได้"));
  };
  const onDragOver = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  const pasteFromClipboard = () => {
    void window.cwinmux.readClipboard().then((r) => {
      const added = r.kind === "paths" ? add(r.paths) : 0;
      flash(added ? `เพิ่ม ${added} รูปจากคลิปบอร์ด` : "คลิปบอร์ดไม่มีรูป (ลอง Win+Shift+S แล้วกดอีกครั้ง)");
    }).catch(() => flash("อ่านคลิปบอร์ดไม่ได้"));
  };

  useEffect(() => { if (open) panel.current?.focus(); }, [open]);

  const dropProps = { onDragOver, onDragEnter: onDragOver, onDragLeave: () => setOver(false), onDrop };

  if (!open) {
    return (
      <button type="button" className={`image-tray-pill${over ? " over" : ""}${fileDrag ? " file-drag" : ""}`} {...dropProps} onClick={() => setOpen(true)}
        title="กล่องรูป: ลากรูปมาวาง หรือคลิกแล้วกด Ctrl+V" aria-label={`Image tray, ${items.length} images`}>
        <ImageIcon /> {fileDrag ? "วางที่นี่ = เก็บไว้ก่อน" : "กล่องรูป"} {items.length > 0 && <b>{items.length}</b>}
      </button>
    );
  }

  return (
    <div ref={panel} tabIndex={-1} className={`image-tray${over ? " over" : ""}`} role="dialog" aria-label="Image tray" {...dropProps}
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
        if (e.ctrlKey && (e.key === "v" || e.key === "V")) { e.preventDefault(); pasteFromClipboard(); }
        e.stopPropagation();
      }}>
      <header>
        <strong><ImageIcon /> กล่องรูป <span className="image-tray-count">{items.length} รูป</span></strong>
        <button type="button" className="image-tray-x" aria-label="ย่อกล่องรูป" title="ย่อ (Esc)" onClick={() => setOpen(false)}><CloseIcon /></button>
      </header>
      <div className="image-tray-drop">ลากรูปมาวางที่นี่ หรือกด <kbd>Ctrl</kbd>+<kbd>V</kbd> เพื่อวางภาพที่ copy ไว้</div>
      <div className="image-tray-actions">
        <button type="button" onClick={pasteFromClipboard}>วางจากคลิปบอร์ด</button>
        <button type="button" className="primary" disabled={items.length === 0} title="ใส่ path ของทุกรูปลงช่องที่เลือกอยู่"
          onClick={() => flash(sendPaths(items.map((i) => i.path)) ?? `ส่ง ${items.length} รูปเข้าช่องแล้ว — กด Enter ในช่องเพื่อส่งให้ AI`)}>ส่งทั้งหมดเข้าช่อง</button>
        <button type="button" disabled={items.length === 0} onClick={() => { if (window.confirm("ล้างรายการรูปในกล่อง? (ไฟล์จริงไม่ถูกลบ)")) clear(); }}>ล้างรายการ</button>
      </div>
      {note && <p className="image-tray-note" role="status">{note}</p>}
      <ul className="image-tray-list">
        {items.length === 0 && <li className="image-tray-empty">ยังไม่มีรูป</li>}
        {items.map((item) => (
          <li key={item.path}>
            <Thumb path={item.path} />
            <div className="image-tray-meta">
              <span className="image-tray-name" title={item.path}>{fileName(item.path)}</span>
              <span className="image-tray-path" title={item.path}>{item.path}</span>
              <span className="image-tray-row-actions">
                <button type="button" title="ใส่ path รูปนี้ลงช่องที่เลือก" onClick={() => flash(sendPaths([item.path]) ?? "ส่งเข้าช่องแล้ว — กด Enter ในช่องเพื่อส่ง")}>ส่งเข้าช่อง</button>
                <button type="button" title="คัดลอก path" onClick={() => { void navigator.clipboard.writeText(item.path).then(() => flash("คัดลอก path แล้ว")).catch(() => flash("คัดลอกไม่ได้")); }}>คัดลอก path</button>
                <button type="button" aria-label={`เอา ${fileName(item.path)} ออก`} title="เอาออกจากกล่อง (ไฟล์จริงไม่ถูกลบ)" onClick={() => remove(item.path)}><CloseIcon /></button>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
