import { useEffect, useState } from "react";
import { useNotificationStore } from "./store/notificationStore";

/**
 * Attention ring drawn around a pane whose surface has an unread notification
 * (M3a). A sibling overlay div — NOT a wrapper around the terminal — so the
 * cached xterm instance never re-renders when notification state changes
 * (perf rule: store updates must not touch the terminal / its pid).
 *
 * Visuals port cmux's Swift ring (Sources/Panels/Panel.swift):
 *   - rounded-rect stroke, cornerRadius 6, lineWidth 2.5, inset 2
 *     (PanelOverlayRingMetrics), accent `--cmux-accent` (systemBlue family).
 *   - steady ring glow: opacity 0.35, radius 3 (WorkspaceAttentionCoordinator
 *     .notificationRingStyle).
 *   - arrival flash: the FocusFlashPattern — values [0,1,0,1,0] over 0.9s
 *     (two pulses, easeOut/easeIn), a brighter glow (0.6 / radius 6,
 *     .flashRingStyle) — then settles to the steady ring until read.
 *
 * The flash replays whenever a NEW notification lands on the surface (keyed on
 * the unread entry's id), matching cmux's per-arrival flash.
 */
export function NotificationRing({ surfaceId }: { surfaceId: string }) {
  const active = useNotificationStore((s) => s.view.attentionSurfaces.includes(surfaceId));
  const latestUnreadId = useNotificationStore((s) => {
    const n = s.view.notifications.find((x) => x.surfaceId === surfaceId && !x.read);
    return n?.id ?? null;
  });

  const [flashing, setFlashing] = useState(false);

  // Replay the arrival flash whenever the surface's newest unread changes.
  useEffect(() => {
    if (latestUnreadId === null) {
      setFlashing(false);
      return;
    }
    setFlashing(true);
    const t = setTimeout(() => setFlashing(false), 900); // FocusFlashPattern.duration
    return () => clearTimeout(t);
  }, [latestUnreadId]);

  if (!active) return null;

  return (
    <div
      className={flashing ? "notif-ring flashing" : "notif-ring"}
      data-testid="notif-ring"
      data-surface-id={surfaceId}
      aria-hidden
    />
  );
}
