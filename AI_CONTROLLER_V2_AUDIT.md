# AI Controller V2 — Repository Audit

Date: 2026-12-23 · Branch: `feature/ai-controller-v2` · HEAD: `3e1ae42` · Read-only: no source, config or dependency changes.

**Evidence labels:** **[run]** executed during this audit · **[code]** verified by reading source, not executed · **[doc]** vendor documentation · **[assume]** not verified.

## 1. Summary

The repository is a solid, well-layered **Telegram-driven git + Claude task runner**. It is not yet a remote development platform: there is no HTTP/WebSocket API, database, Android app, free-form chat, Codex integration, account profiles, project management, terminal, file manager, Docker/runtime control or resource monitoring.

The git layer, approval decorator chain, pipeline and `ApplicationService` DTOs are worth keeping. No rewrite is needed.

### Blockers (fix before building anything)

| # | Blocker | Evidence |
|---|---|---|
| B1 | Claude cannot be launched on native Windows: `spawn("claude")` returns `ENOENT` (npm `.cmd` shim). Same for `codex`. | [run] `src/claude/ClaudeProcessRunner.ts:12` |
| B2 | Git option injection: `/rebase --exec=<cmd>` reaches `git rebase` as one argument and would run a shell command. The approval prompt does not show the ref. `/show` and `/diff` accept `--output=<path>` with no approval. | [code] `telegram/CommandParser.ts:114,273-281`, `git/GitConstants.ts:133,174`, `gitorchestration/CommandOrchestrator.ts:58` |
| B3 | Background autonomous execution is on unconditionally (hourly) and can commit without approval; only push/merge are gated. | [code] `src/index.ts:595-614`, `autonomousexecution/AutonomousExecutionOrchestrator.ts:55`, `config/controller.yaml` |
| B4 | Approval keys are not unique per request, so an old Approve button can approve a later, different action. All autonomous approvals share `telegram:<chat>:0`. | [code] `telegram/TelegramApprovalProvider.ts:45-70`, `src/index.ts:487` |
| B5 | Config hardcodes `/home/aiagent/...`; a missing repository path fails the whole registry load, so startup will likely fail on this PC. | [code, startup not run] `config/repositories.yaml`, `config/controller.yaml` |

## 2. Baseline

| Check | Result |
|---|---|
| `tsc --noEmit` | Pass [run] |
| `vitest run` | 340 of 342 pass; 2 fail in `git/__tests__/WorkingTreeService.test.ts` (CRLF vs LF; `core.autocrlf=true` here) [run] |
| Tools | Claude Code 2.1.357, Codex CLI 0.180.0, git 2.44, gh 2.108; no `glab`, no `docker` [run] |
| Size | 422 tracked files; runtime dependency is only `yaml` [run] |

The application itself was not started (it would contact Telegram). `gh` and CLI login state were not checked.

## 3. Architecture and execution flow [code]

```
Telegram long poll → TelegramAdapter (user-id allowlist) → CommandParser
  ├─ queries → ApplicationService (structured DTOs)
  └─ tasks   → ExecutionPipeline → ExecutionStateTracker → MemoryRecording
               → ApprovalEngine → ControllerCore → TaskPlanner → workflow
                                                   ├─ CommandOrchestrator → git / gh
                                                   └─ ClaudeAdapter → claude --print (stream-json)
BackgroundRuntime: health 60s · monitoring 15m · plan recording 1h · autonomous execution 1h
```

One formatted reply is sent when a run finishes. Claude's stream is concatenated, never forwarded live.

## 4. Feature status

| Requirement | Status | Notes |
|---|---|---|
| Claude integration | Partial, broken on Windows | Fixed prompt templates (`analyze/review/explain/implement/fix`); no free chat. |
| Codex integration | Missing | |
| Account profiles, selection, usage | Missing | |
| Session resume | Partial | In-memory, 30 min idle; uses `--continue` (cwd-based), no session ID. |
| Persistent conversations, streaming | Missing | |
| Task cancel / history | Partial | Cancel and timeout exist; no queue or retry; a second task throws. History is JSONL events. |
| Project clone/create/archive/remove | Missing | Static YAML list; active repo held in memory. |
| Per-project env/config | Missing | |
| Git status/diff/commit/push/branch/merge/rebase/sync/discard/undo | Implemented | Wired and mostly tested. |
| GitHub | Partial | `gh pr create/view/list` only. No clone, PR merge/review/close. |
| GitLab | Missing | |
| Approval gates | Partial, flawed | See §6. |
| Terminal, file manager, preview | Missing | |
| Service / Docker lifecycle | Missing | No docker or compose calls anywhere. |
| CPU/RAM/disk monitoring, limits | Missing | "Diagnostics" covers app state only. Only limit: `max_concurrent_jobs`. |
| REST/WebSocket, Android app | Missing | |
| Telegram | Implemented | Keep as optional interface. |
| Audit log | Partial | Event JSONL and git journal; no rotation, no actor/device. |
| Secret redaction | Missing | |

### Built but not reachable or broken [code]
- `admin/`, `control/`, engineering workspace/assistance and most autonomous-plan queries have no Telegram command.
- `ContextBuilder` history is not injected into prompts.
- Approval-gated recover, resume, conflict resolve and pushed-commit undo pass a repository ID as `correlationId`, so Telegram always denies them (`recovery/RepositoryRecoveryWorkflow.ts:39`, `gitengines/ConflictResolutionEngine.ts:112`, `undo/SafeUndoFramework.ts:64`).
- `create-pr`/`list-prs` are absent from the bot command list.
- `workspace.root`, `logging.*`, `config/github.yaml` auto options are validated or present but unused.

## 5. Reuse map

| Keep as is | Keep, adapt | Replace or add |
|---|---|---|
| `git/*`, `gitstate/`, `gittransaction/`, `undo/`, `WorkingTreeService` | `ApprovalEngine` (new broker provider), `ApplicationService`, `ExecutionPipeline`, `TaskPlanner`, `RepositoryRegistry`, `ClaudeProcessRunner`, `GithubAdapter`, journal storage | Agent runners, profiles, conversations, API server, SQLite store, project service, redaction, resource monitor, mobile app |

Freeze (do not extend for V2): the `plan*`, `scheduling`, `strategy`, `autonomy`, `recommendations` stack. It serves autonomous behaviour that V2 disables by default. Deleting it is not required.

**API seam:** `IApplicationService` and `ExecutionPipeline.run(PipelineRequest)` are transport-neutral. Coupling to remove: approvals live inside `TelegramApprovalProvider`; `run()` returns no task ID or event stream; artifact admin checks sit in `TelegramAdapter`; Telegram objects are constructed unconditionally in `index.ts`.

## 6. Security findings

| Sev | Finding | Evidence |
|---|---|---|
| Critical | Option injection (B2). `switch-branch`/`merge` refs also lack a leading `-` check. | [code] |
| High | Autonomous commits (B3); stale/shared approvals (B4). | [code] |
| High | Child processes (git hooks, gh, Claude) inherit the full environment, including the bot token. | [code] |
| High | No redaction: Claude output, diffs, git/gh args and stderr go to chat and logs. | [code] `git/errors.ts`, `telegram/ResponseFormatter.ts` |
| High | Claude runs with `acceptEdits`; an agent running as your OS user can read anything you can, including other profiles' credentials. Prompt injection from repository content has no specific defence. | [code] `config/claude.yaml`; isolation limit is by design of OS permissions |
| Medium | Not approval-gated: commit, create PR, discard task (`reset --hard` + `clean -fd`), AI edits. If `approval.mode` ≠ `manual`, task gating is off. | [code] `approval/ApprovalPolicy.ts` |
| Medium | Ordinary text beginning `push`, `commit`, `fix` executes (slash optional). Queued commands run after restart (poll offset not persisted). Active repo is global mutable state. | [code] `CommandParser.ts:158`, `TelegramAdapter.ts:82` |
| Medium | No per-repository lock; discard/undo/recovery bypass the task counter. Git workflows ignore abort, so a "cancelled" push may still complete. Undo can destroy later work (HEAD not checked). | [code] |
| Medium | Kill terminates only the direct child (no process tree). Git/gh have no timeout or `GIT_TERMINAL_PROMPT=0`; 1 MB output buffer. | [code] |
| Low | `config/telegram.yaml` tracks real numeric user IDs; `repositories.yaml` tracks private project names. No chat-type check in groups. | [code] |

Authorization by Telegram user ID is applied to messages, callbacks and approvals [code].

## 7. Persistence and resources [code]

- Flat files only. `events.jsonl` is read in full for every recent-events query and one corrupt line throws. `events.jsonl`, `autonomous-plans.jsonl` (hourly), artifacts and `git-journal/` grow without bound.
- `failure-state.json`, `recommendation-state.json` and journal updates are written non-atomically.
- Lost on restart: sessions, pending approvals, running tasks, active repo, maintenance/cooldown state.
- Monitoring runs git and likely `gh` over every repository every 15 minutes; cost grows with repository count.
- Undo snapshots rehash the whole tree before and after each undoable task; slow on large repositories.
- Backup script covers the memory directory only.

## 8. Windows and Linux

| Item | Windows | Ubuntu |
|---|---|---|
| CLI spawn (B1) | Broken | Works if on PATH |
| Config paths (B5) | Broken | Only for user `aiagent` |
| `scripts/start.sh`, `backup-memory.sh` | Need Git Bash | OK |
| SIGTERM shutdown (PM2) | Unreliable | OK |
| `.git` assumed a directory in conflict detection | Linked worktrees misdetected | Same |
| 2 CRLF test failures | Yes | No |

Docs gaps: `DEPLOYMENT.md` omits two state files and the fatal bad-path case; README presents the system as approval-gated while autonomous commit is not.

## 9. CLI integration feasibility

**Claude** [run/doc]: `-p`, `--output-format stream-json`, `--input-format stream-json`, `--session-id`, `--resume`, `--permission-mode`, `--permission-prompts host`, `--disallowedTools` exist. `CLAUDE_CONFIG_DIR` gives each profile its own credentials and history (Console sign-in without an API key is the documented exception).

**Codex** [run]: `codex exec --json`, `exec resume <id>`, `-s workspace-write`, `CODEX_HOME`, `login --device-auth`. `app-server` (experimental) exposes approval requests and account rate limits; use later, not for MVP. The exact JSONL event shapes are [assume] until a fixture is captured.

**Usage visibility:** per-turn token data should be available from both streams [assume]. Remaining subscription quota: Codex via app-server (experimental); Claude has no verified headless source, so show "unavailable".

**Terms** [doc, `code.claude.com/docs/en/legal-and-compliance`]: subscription sign-in is for ordinary use of Claude Code by the subscriber. Third-party apps may not offer Claude.ai login, route requests through subscription credentials for users, or collect or store its tokens. Design rule: run the unmodified CLI, sign in on the host with the CLI's own flow, never read or copy credential files, never auto-rotate accounts on a limit. Whether a personal remote front end counts as "ordinary use" is your judgement; API keys are the unambiguous option. OpenAI's terms were not reviewed.

## 10. Dependencies [run]

`npm audit`: 16 (1 critical, 11 high, 4 moderate). `npm audit --omit=dev`: **0**. Every finding is in development tooling.

| Group | Packages | Exposure |
|---|---|---|
| Direct | `pm2` (high), `vitest` (moderate) | pm2 is a devDependency but is the documented production supervisor, so its chain is real production exposure if used. |
| Via pm2 | `js-yaml`, `proxy-agent`, `pac-proxy-agent`, `get-uri`, `basic-ftp`, `semver`, `ws` | Running supervisor. |
| Via vitest/vite | `vite` (critical), `@vitest/mocker`, `postcss`, `source-map-js`, `nanoid` | Dev machine only; do not expose a Vite/Vitest server. |
| Other transitive | `follow-redirects`, `ip-address` | Parent not traced. |

npm reports a fix available for all 16. Recommendation: on the VPS use systemd and drop `pm2`; update `vitest` in a separate approved change. Do not ship V2's API `ws` usage on the vulnerable transitive copy.

## 11. Interfaces, storage, Android

The REST/WebSocket contract and SQLite schema are specified in the implementation plan (§3).

Android [assume unless noted]: Expo (React Native) fits. Physical-device development via Expo Go; APK via EAS cloud build (free quota applies), so no Android Studio. Remote push does not work in Expo Go and needs FCM credentials, so it is post-MVP. Release builds block cleartext HTTP, so serve HTTPS (Tailscale Serve recommended; no public port).

## 12. Testing and deployment prerequisites

- Fix the CRLF tests; add tests for ref validation, approval broker, auth, path guard and each runner's parser (fixtures).
- Host: Node ≥ 22.13 (for unflagged `node:sqlite` [assume]), git, gh, both CLIs signed in per profile.
- Phone and host on the same Tailscale network.
- VPS: non-root user, systemd, backups of the SQLite file and projects. 4 vCPU/8 GB/100 GB within BDT 1,000/month is [assume]; check prices at purchase time. No VPS action was taken.

## 13. Not examined closely

Internals of `recovery/RepositoryRecoveryWorkflow`, `decisions`, `strategy`, `coordination`; merge/rebase/sync/conflict engines have no dedicated tests seen.
