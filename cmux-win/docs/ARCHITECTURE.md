# DIANA architecture

DIANA is a modular desktop application in one deployment unit. Logical modules do not imply separate background services.

```mermaid
flowchart LR
    U[User] --> R[Electron renderer\nworkspace/sidebar/panes]
    R <--> M[Electron main\nDIANA services]
    M --> T[Terminal host\nnode-pty + ConPTY]
    T --> PS[PowerShell / CMD / Git Bash / WSL / SSH]
    T --> C[Claude Code CLI]
    T --> X[Codex CLI]
    T --> H[Hermes CLI/TUI]

    M <--> B[Local event bus]
    M <--> P[Project + workspace manager]
    M <--> A[Account launch profiles]
    M <--> G[Agent/task registry]
    M <--> S[Session store]
    M <--> N[Notifications]
    M <--> Q[Usage adapters]

    CLI[cmux-win / diana-workspace CLI] <--> I[Local named pipe\nstructured control protocol]
    I <--> M
    HP[Hermes plugin\ndiana-agent-bridge] <--> I
    H --> HP
```

## Boundaries

- Terminal content is sensitive. Do not log keystrokes, prompts, responses, tool payloads, screen contents or credentials.
- Account selection is process-scoped. The launcher supplies `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `HERMES_HOME` only to the selected terminal process and descendants.
- Native CLI credential stores remain authoritative. DIANA stores profile IDs, display names, paths and health timestamps—not access/refresh tokens.
- The named pipe accepts structured methods and arguments. Shell commands are argument arrays; task prompts are never concatenated into PowerShell command strings.
- Every agent record maps to a real terminal surface. A Hermes plugin may request work but cannot create a hidden coding loop.
- Project, account and terminal IDs are explicit. Similar names never imply identity.

## Persistence

Reuse cmux-win JSONC configuration and session store for application settings/layout. Add one local SQLite database only when project/task/agent/event queries require it. The database must exclude native credentials and terminal transcript content. Schema migration and corruption recovery are mandatory before enabling it.

## Extension points

- Native CLI adapters normalize launch, hook installation, resume and authoritative status.
- Hermes integration is a standalone plugin using the local control contract, consistent with Hermes's narrow-core/plugin policy.
- Usage adapters return `available`, `unavailable`, `stale` or provider error with observation time. They never infer quota percentages from tokens.

