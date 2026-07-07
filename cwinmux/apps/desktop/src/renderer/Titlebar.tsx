interface TitlebarProps {
  pid: number | null;
  shell: string;
}

/**
 * Slim custom titlebar strip. On win32 it sits under the native titleBarOverlay
 * window controls; on other platforms it's just an info strip. Becomes the real
 * cmux-style titlebar in M2.
 */
export function Titlebar({ pid, shell }: TitlebarProps) {
  return (
    <div className="titlebar">
      <span className="app-name">cwinmux</span>
      <span className="meta">
        {shell}
        {pid !== null ? ` · pid ${pid}` : " · starting…"}
      </span>
    </div>
  );
}
