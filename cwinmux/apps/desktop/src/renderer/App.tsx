import { useCallback, useMemo, useState } from "react";
import { Titlebar } from "./Titlebar";
import { TerminalPane } from "./TerminalPane";
import type { RendererSpawnSpec } from "../shared/ipc";

type PaneSpec = Omit<RendererSpawnSpec, "surfaceId" | "cols" | "rows">;

export function App() {
  const [pid, setPid] = useState<number | null>(null);

  // Platform default shell. The full Store-alias/WSL resolver lands in M1; here
  // the renderer just names a ShellKind and main resolves the executable.
  const spec = useMemo<PaneSpec>(
    () => ({ shell: window.cwinmux.platform === "win32" ? "pwsh" : "posix" }),
    [],
  );

  const onPid = useCallback((p: number) => setPid(p), []);

  return (
    <div className="app">
      <Titlebar pid={pid} shell={spec.shell} />
      <TerminalPane spec={spec} onPid={onPid} />
    </div>
  );
}
