interface TitlebarProps {
  pid: number | null;
  shell: string;
  /** OSC 0/2 terminal title (null until the shell/agent sets one). */
  title: string | null;
}

/**
 * Slim custom titlebar strip. On win32 it sits under the native titleBarOverlay
 * window controls; on other platforms it's just an info strip. Shows the
 * OSC 0/2 terminal title when set. Becomes the real cmux-style titlebar in M2.
 */
export function Titlebar({ pid, shell, title }: TitlebarProps) {
  return (
    <div className="titlebar">
      <span className="app-name">cwinmux</span>
      {title !== null && (
        <span className="term-title" title={title}>
          {title}
        </span>
      )}
      <span className="meta">
        {shell}
        {pid !== null ? ` · pid ${pid}` : " · starting…"}
      </span>
    </div>
  );
}
