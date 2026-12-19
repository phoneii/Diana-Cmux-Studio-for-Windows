import { useState } from "react";
import { useDianaStore } from "./diana-state";
import type { DianaProfile } from "../shared/diana";

/**
 * Owner 2026-12-19: pick another Claude account in the pane header and the same
 * chat carries on there with its history (for when auto failover did not move it).
 */
export async function switchPaneAccount(surfaceId: string, profile: DianaProfile): Promise<void> {
  if (!window.confirm(`ย้ายแชทนี้ไปใช้ ${profile.name}? ประวัติแชทเดิมยังอยู่ครบ`)) return;
  const refused = await window.cwinmux.switchAccount(surfaceId, profile.id).catch(() => "สลับบัญชีไม่สำเร็จ");
  if (refused) useDianaStore.getState().setError(refused);
}

export function AccountSwitch({ surfaceId, account, running, profiles }: { surfaceId: string; account: string; running: boolean; profiles: readonly DianaProfile[] }) {
  const [moving, setMoving] = useState(false);
  const claude = profiles.filter((p) => p.provider === "claude");
  const current = claude.find((p) => p.name === account);
  const disabled = running || moving;
  return (
    <select className="diana-pane-account" aria-label="Claude account" value={current?.id ?? ""} disabled={disabled}
      title={running ? "Claude กำลังทำงาน รอให้เสร็จก่อนแล้วค่อยสลับบัญชี" : moving ? "กำลังสลับบัญชี" : "คลิกเพื่อย้ายแชทนี้ไปบัญชีอื่น"}
      onChange={(e) => {
        const target = claude.find((p) => p.id === e.target.value);
        if (!target || target === current) return;
        setMoving(true);
        void switchPaneAccount(surfaceId, target).finally(() => setMoving(false));
      }}>
      {!current && <option value="">{account}</option>}
      {claude.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}
