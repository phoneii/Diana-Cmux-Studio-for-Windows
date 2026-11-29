import { useEffect, useRef, useState, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import { fileName, paneImages, useImageTray } from "./image-tray";
import { formatPathForShell } from "./image-input";
import { getInstance } from "./terminal-instance";
import { useWorkspaceStore } from "./store/workspaceStore";
import { CloseIcon } from "./icons";

const ImageIcon = (): ReactElement => (
  <svg className="ui-icon" width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false">
    <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.4" /><circle cx="5.6" cy="6.3" r="1.2" /><path d="m2.2 12 3.6-3.4 2.6 2.3 2.2-1.9 3.4 3" />
  </svg>
);

function sendTo(surfaceId: string, paths: string[]): string | null {
  const inst = getInstance(surfaceId);
  if (!inst) return "ช่องนี้ยังไม่พร้อม";
  const shell = useWorkspaceStore.getState().surfaces[surfaceId]?.shell;
  inst.term.paste(paths.map((p) => formatPathForShell(p, shell)).join(" ") + " ");
  inst.term.focus();
  return null;
}

function Thumb({ path }: { path: string }): ReactElement {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let live = true; void window.cwinmux.imageThumb(path).then((d) => { if (live) setSrc(d); }).catch(() => {}); return () => { live = false; }; }, [path]);
  return src ? <img className="image-tray-thumb" src={src} alt="" /> : <span className="image-tray-thumb missing" title="ไม่พบไฟล์">?</span>;
}

/**
 * The pictures of one pane, in its header (owner 2026-11-29: show which section
 * a picture belongs to, and stay out of the way). Hidden until the pane has a picture.
 */
export function PaneImages({ surfaceId }: { surfaceId: string }): ReactElement | null {
  const items = useImageTray(useShallow((s) => paneImages(s.items, surfaceId)));
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const flash = (text: string | null) => { setNote(text); if (text) setTimeout(() => setNote((n) => (n === text ? null : n)), 3000); };
  const close = () => setAnchor(null);

  useEffect(() => {
    if (!anchor) return;
    panel.current?.focus();
    const outside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !button.current?.contains(t)) close();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", close);
    return () => { window.removeEventListener("pointerdown", outside, true); window.removeEventListener("resize", close); };
  }, [anchor]);
  useEffect(() => { if (items.length === 0) close(); }, [items.length]);

  if (items.length === 0) return null;
  const { remove, clear } = useImageTray.getState();
  const width = Math.min(340, window.innerWidth - 16);
  const left = anchor ? Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8)) : 0;

  return (
    <>
      <button ref={button} type="button" className={`pane-images${anchor ? " open" : ""}`} aria-label={`รูปของช่องนี้ ${items.length} รูป`} title={`รูปที่ส่งเข้าช่องนี้ ${items.length} รูป — คลิกเพื่อดู`}
        onClick={() => setAnchor(anchor ? null : button.current!.getBoundingClientRect())}>
        <ImageIcon /><b>{items.length}</b>
      </button>
      {anchor && createPortal(
        <div ref={panel} tabIndex={-1} className="image-tray" role="dialog" aria-label="รูปของช่องนี้" style={{ top: anchor.bottom + 4, left, width }}
          onKeyDown={(e) => { if (e.key === "Escape") close(); e.stopPropagation(); }}>
          <header>
            <strong><ImageIcon /> รูปของช่องนี้ <span className="image-tray-count">{items.length} รูป</span></strong>
            <span className="image-tray-head-actions">
              <button type="button" title="ใส่ path ทุกรูปลงช่องนี้อีกครั้ง" onClick={() => flash(sendTo(surfaceId, items.map((i) => i.path)) ?? "ใส่แล้ว — กด Enter เพื่อส่งให้ AI")}>ส่งทั้งหมด</button>
              <button type="button" title="ล้างรายการ (ไฟล์จริงไม่ถูกลบ)" onClick={() => { clear(surfaceId); }}>ล้าง</button>
              <button type="button" className="image-tray-x" aria-label="ปิด" title="ปิด (Esc)" onClick={close}><CloseIcon /></button>
            </span>
          </header>
          {note && <p className="image-tray-note" role="status">{note}</p>}
          <ul className="image-tray-list">
            {items.map((item) => (
              <li key={item.path}>
                <Thumb path={item.path} />
                <div className="image-tray-meta">
                  <span className="image-tray-name" title={item.path}>{fileName(item.path)}</span>
                  <span className="image-tray-path" title={item.path}>{item.path}</span>
                  <span className="image-tray-row-actions">
                    <button type="button" title="ใส่ path รูปนี้ลงช่องนี้อีกครั้ง" onClick={() => flash(sendTo(surfaceId, [item.path]) ?? "ใส่แล้ว — กด Enter เพื่อส่ง")}>ส่งอีกครั้ง</button>
                    <button type="button" title="คัดลอก path" onClick={() => { void navigator.clipboard.writeText(item.path).then(() => flash("คัดลอก path แล้ว")).catch(() => flash("คัดลอกไม่ได้")); }}>คัดลอก path</button>
                    <button type="button" aria-label={`เอา ${fileName(item.path)} ออก`} title="เอาออกจากรายการ (ไฟล์จริงไม่ถูกลบ)" onClick={() => remove(surfaceId, item.path)}><CloseIcon /></button>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>,
        document.body,
      )}
    </>
  );
}
