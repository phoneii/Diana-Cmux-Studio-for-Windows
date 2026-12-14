import { useAgentStore } from "./store/agentStore";
import { getPane } from "./pane-registry";

const timeOf = (ms: number): string => new Date(ms).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });

/**
 * A pane whose Claude was put to sleep to free RAM (main/agents/pane-sleep.ts): where
 * it belongs and how to bring the chat back. A click anywhere, or Enter in the pane
 * (handled in main), types the resume line. A sibling overlay, like NotificationRing,
 * so the terminal never re-renders.
 */
export function SleepingPane({ surfaceId }: { surfaceId: string }) {
  const info = useAgentStore((s) => s.view.surfaces[surfaceId]?.sleeping ?? null);
  if (!info) return null;
  const wake = (): void => {
    window.cwinmux.sleepAction(surfaceId, "wake");
    getPane(surfaceId)?.focus();
  };
  return (
    <div className="sleeping-pane" role="button" tabIndex={0} aria-label="ช่องนี้พักอยู่ คลิกเพื่อคุยต่อ" onClick={wake}
      onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); wake(); } }}>
      <div className="sleeping-card">
        <strong>ช่องนี้พักอยู่ เพื่อคืนแรมให้เครื่อง</strong>
        <dl>
          <dt>Section</dt><dd>{info.section}</dd>
          <dt>ช่อง</dt><dd>{info.pane}</dd>
          <dt>บัญชี</dt><dd>{info.account ?? "-"}</dd>
          <dt>พักตอน</dt><dd>{timeOf(info.at)} (ไม่มีใครใช้นานเกินกำหนด)</dd>
        </dl>
        <code title="คำสั่งที่จะพิมพ์ให้เมื่อกดคุยต่อ">{info.resumeLine}</code>
        <p className="sleeping-cta">คลิก หรือกด Enter เพื่อคุยต่อ แชตเดิมจะกลับมา</p>
        <button type="button" className="sleeping-shell" onClick={(e) => { e.stopPropagation(); window.cwinmux.sleepAction(surfaceId, "shell"); getPane(surfaceId)?.focus(); }}>
          ใช้ช่องนี้เป็น shell ธรรมดา
        </button>
        <small>บันทึกไว้ใน %APPDATA%\DIANA\sleeping-panes.md ด้วย</small>
      </div>
    </div>
  );
}
