# AI Controller V2 — Implementation Plan (for Codex)

Self-contained. Companion detail: `AI_CONTROLLER_V2_AUDIT.md`. **Do not start until the owner approves.**

## Execution status — 2026-12-23

Status is recorded against the original batch requirements below; no requirement has been removed.

### B0 status

- **Implemented:** Windows/Linux CLI resolution using PATH and installed package `bin` metadata; prompt over stdin; allowlisted child environments; timeout and process-tree cancellation for Claude, Git and GitHub CLI runs; Git option/ref validation; Git hooks disabled for controller Git invocations; autonomous workers disabled by default; sensitive Git task approvals are unconditional; Telegram approvals use unique one-use IDs with expiry and action details; portable config paths; invalid repository entries are skipped; output/error/log redaction; CRLF fixture fix.
- **Verified:** Typecheck and focused B0 regressions passed. Disposable Windows parent/child/grandchild cancellation passed and confirmed both descendants gone. Installed Claude resolution/version launch passed. Installed Codex resolution and `codex exec --help` passed. The installed Claude help confirms `--tools ""` means no tools. `claude auth status --json` reported `loggedIn=true`; no account or credential values were displayed. One minimal Claude prompt through `ClaudeAdapter` in a disposable repository passed with the exact response marker `AIC_B0_READY` when the test had network access. One minimal Codex prompt using `exec --json -s read-only -` passed with `AIC_CODEX_READONLY_READY` in a disposable repository.
- **Timeout root cause:** Default sandbox execution cannot connect to either provider API on TCP 443 (`api.anthropic.com` and `api.openai.com` both failed); the Node CLI emitted repeated `system/api_retry` events and did not complete. The same provider TCP checks succeeded under narrow, reviewed network escalation, and the ClaudeAdapter prompt then completed in 3.75 seconds. This locates the timeout at the sandbox network boundary, not stdin EOF, the allowlisted environment, CLI argument parsing, stream parsing or process exit. The sandbox was left enabled. No runtime code change was needed.
- **Acceptance:** B0 accepted. B1-B5 implementation and B6-A local integration are recorded below. APK work (B6-B) remains unstarted.
- **Audit status:** `npm audit --json` and `npm audit --omit=dev --json` were retried; both failed because the npm registry audit endpoint was unreachable. No dependency changes were made. The audit report’s existing 16-advisory inventory remains the last available result.

### Security architecture required before B2 command execution

B0 currently launches Claude with permission mode `plan`, an explicit empty built-in tool list, and strict MCP configuration. This prevents direct CLI shell, file-edit, Git metadata and MCP tool operations. Preserve this fail-closed default until a later implementation supplies a brokered command path. B2 must not restore unrestricted Bash. Approved build, test and development commands need a command broker that binds approval to the exact executable, argv, project, working directory, environment profile and operator; validates against a versioned allowlist; runs with bounded time/output and process-tree cancellation; and executes inside an OS-enforced per-project sandbox. The sandbox must constrain filesystem writes and reads, process creation and network access on both Windows and Ubuntu. Git mutations must stay in the brokered Git service with hooks disabled unless a separately approved hook policy exists. File tools must use the same project path guard and sandbox. Tests must demonstrate that prompt injection cannot access host credentials, `.git` internals, unapproved commands or paths outside the project.

### B1 status

**Implemented and verified on Windows (2026-12-23).** B1 added shared transport-neutral API DTO/event contracts and provider-neutral agent interfaces; a `node:sqlite` database with safe default data location, WAL, foreign keys, indexes, nested transactions, and versioned idempotent migrations; a persistent EventBus with ordered replay, monotonic SQLite sequence numbers, retention pruning, and redaction before persistence/delivery; and a persistent ApprovalBroker with unique IDs, exact request binding, configured-operator authorization, expiry, atomic first-decision-wins settlement, restart expiry, and durable approval events. TelegramApprovalProvider can use the broker while retaining its existing in-memory compatibility path.

- **Focused verification:** 4 B1 test files, 9 tests passed. Covers schema migration/reopen, WAL/FKs/indexes and transaction rollback, durable event ordering/replay/redaction/retention, approval binding and concurrent decisions, replay rejection, expiry/restart recovery, and Telegram callback compatibility through the broker.
- **Integration verification:** `npx tsc --noEmit` passed. One full `npx vitest run`: 41 files passed, 4 skipped; 357 tests passed, 4 skipped (361 total). `git diff --check` passed.
- **Dependencies/advisories:** no packages were added or upgraded. The 16 advisories remain unresolved; npm audit endpoints were unreachable in the B0 check, and this batch did not retry them.
- **Execution boundary:** B0's fail-closed agent execution remains unchanged. Build/test/development commands remain blocked until the B2 command broker and OS isolation architecture are implemented and accepted.
- **Integration:** B1 supplies stable contracts, persistence primitives, event payloads and approval interfaces. B2-B5 and B6-A implementations are recorded below.

### B2 status

**Implemented:** Claude and Codex runners use isolated CLI profile homes and official CLI authentication, with conversation persistence/session resume, JSONL streaming/parsing, usage events where available, cancellation, bounded retry/history, and a persistent task queue with startup recovery. Admission is limited to two active tasks and one writer per project, using the shared project lock. Read-only tool/permission settings remain enforced; arbitrary shell and file-writing capabilities remain unavailable pending brokered OS isolation. Actual redacted read-only JSONL fixtures from both installed CLIs are checked in.

- **Focused verification:** runner/parser/task-queue regression tests passed, including safe CLI argument construction and real-format fixtures. The combined backend focused run passed 34 tests across 12 files; typecheck passed.
- **Live checks:** Minimal read-only Claude and Codex CLI prompts returned the expected markers in disposable workspaces. No remote app execution or credential handling was introduced.
- **Integration:** B6-A composes and starts the queue, API services, persistence, and broker. Provider-specific remote/subscription use remains gated pending a definitive terms review for the intended remote product flow. Build, test and development commands remain blocked until the command broker and OS-enforced isolation described above are implemented and accepted.

### B3 status

**Implemented:** SQLite-backed project registry with one-time YAML seed migration; register, clone, list, archive and unregister/physical-delete paths; project path containment including symlink/junction resolution; explicit project context; Git status, diff, history, branches and mutation/PR workflows; persistent approval checks for sensitive operations; and shared fair per-project locking. Internal Telegram approval correlation IDs were corrected while preserving the configured operator route.

- **Focused verification:** Project service and lock regression tests passed in the combined 34-test backend focused run. Coverage includes containment and symlink cases, approval-bound sensitive actions, persistence, cloning a disposable local fixture and lock exclusion.
- **Remaining:** Mobile does not expose physical deletion until its separate approval-request UI flow is wired. B6-A wires the ProjectService to API contracts and the persistent ApprovalBroker for sensitive Git and project operations.

### B4 status

**Implemented:** Fastify REST API and WebSocket server modules; loopback-only bind validation; one-time pairing, hashed device tokens, expiry/revocation; request schemas, rate limits and redacted error envelopes; paged ordered event replay and live streaming with immediate revocation disconnect; resource sampling/admission thresholds; and audit records for sensitive route actions. The API exposes stable service interfaces but is not started or composed by the existing application root.

- **Focused verification:** 6 API/resource tests passed within the combined 34 backend focused tests. They cover auth, token hashing, pair-once semantics, paged replay/live events, revocation disconnect, approval authorization/audit, resource thresholds and non-loopback refusal.
- **Integration:** B6-A supplies concrete adapters, composes the persistent EventBus/ApprovalBroker, and starts the server. Runtime binding remains loopback-only by default.

### B5 status

**Implemented:** Expo mobile app with pairing and SecureStore token storage; project dashboard/management; provider/profile selection and persistent chat screens with streaming, cancel and retry; Git changes/history/actions; approval details/decisions; task history; and resource status. API-backed flows include loading, empty, error, offline and reconnect states. No APK was built.

- **Verification:** Mobile typecheck passed; focused API-client tests passed 5/5; Expo dependency alignment/config checks passed. Local API routes were smoke-tested against the native Windows backend. Physical-device connectivity and live streaming remain unverified.
- **Dependencies:** Mobile npm audit reported 13 advisories (2 moderate, 11 high); no automatic or unrelated upgrades were made.

### B2-B5 integration status

- **Typecheck:** backend `npx tsc --noEmit` and mobile `npm run typecheck` passed.
- **Focused tests:** 12 backend test files, 34 tests passed; mobile 1 test file, 5 tests passed.
- **Full backend suite before B6-A (one run):** 49 files passed, 4 skipped; 386 tests passed, 4 skipped, and 1 failed. `src/gitorchestration/__tests__/integration.test.ts` timed out its diverged-rebase case at the existing 5-second test limit under parallel file execution; cleanup then reported `EBUSY` for its temporary fixture. The same case passed alone in 1.8s. Vitest file parallelism was disabled without changing tests or timeout values.
- **Security/advisories at B2-B5 close:** B0 fail-closed execution remained in force; no command broker/OS isolation, live B6 service wiring, remote mobile exposure, or provider subscription-backed remote execution was enabled. B6-A current audit and implementation status follows.
- **B6-A full backend suite (one run after changes):** 52 files passed, 4 skipped; 389 tests passed and 4 skipped (393 total). Serial file scheduling resolved the observed full-suite timeout; no test timeout was changed.

### B6-A status — local integration, security closure and readiness

**Implemented:** `src/index.ts` now constructs one migrated SQLite database and injects it into the existing repository registry; it composes the persistent EventBus and ApprovalBroker, Claude/Codex runners, profiles, conversations, persistent AI and Git task queues, shared project locks, project/Git services, API/WebSocket server, resource admission, and audit rows. The legacy Telegram provider receives the persistent broker; it has no in-memory fallback in the running application. Telegram can be disabled with `AIC_TELEGRAM_ENABLED=false` without setting a bot token. Shutdown closes the API, broker, database and repository registry.

- **Integration checks:** native Windows startup passed on `127.0.0.1:47840` with Telegram disabled and no provider credentials. Live loopback smoke checks passed for health, pairing, profile creation/login-instructions, and revocation; device tokens were not printed. Disposable-project API integration passed for registration, status, diff, resource sampling, conversation persistence, and an explicitly approved commit. The commit approval displayed affected paths. Approval persistence/restart expiry is covered by B1 database/broker tests. WebSocket replay/revocation and fake-runner task/stream checks remain covered by existing B2/B4 tests. No physical phone was connected.
- **AI execution:** existing default authenticated Claude/Codex acceptance was not repeated. The newly created per-profile homes are empty until the operator completes the displayed official CLI login flow. A new profile-backed AI prompt was therefore not verified. No subscription credentials were copied or exposed.
- **Command execution/security:** project editing, terminal, build and test requests from AI remain disabled. `TaskQueue` rejects `mode: edit`; Claude is launched with no tools/plan mode and Codex with read-only sandbox. B6-A does provide a bounded controller Git task service with explicit approvals for commit, push/force-push, merge, rebase, PR creation, discard, branch deletion and project deletion, plus process-tree cancellation. It does not allow AI subprocesses to invoke those actions.
- **Isolation blocker:** the current Windows Node runner has no OS-enforced filesystem boundary for Claude tool execution and no approval protocol that can forward each generated command to the persistent broker. Codex documents a native Windows workspace sandbox, but the current runner is deliberately fixed to read-only and does not integrate CLI per-command approval prompts with the controller broker. Node child-process timeouts/job termination alone do not restrict filesystem access. Enabling write mode or unrestricted shell would therefore bypass the required exact-command gate. Feasible follow-up choices are a broker-aware Codex Windows sandbox adapter validated on this host, a signed native Windows isolation helper (AppContainer/ACL and process/network policy; requires separate native provisioning), or a separate isolated Linux worker using OS namespaces and restricted network. No option was enabled here.
- **Network access:** API host defaults to `127.0.0.1`, and the server rejects non-loopback binding. For a local Android phone without opening a LAN port, the planned path is USB `adb reverse` for Metro and API ports. It has not been tested on a physical device. Tailscale exposure remains later work.
- **Provider terms:** current official documentation confirms consumer Claude terms cover Claude Code and Codex CLI usage follows ChatGPT terms and plan limits. Those documents do not clearly establish that this specific third-party remote controller may relay subscription-backed execution. Remote subscription-backed operation remains gated pending provider-specific confirmation.
- **Backend dependencies:** final `npm audit` reports 7 advisories (2 moderate, 5 high); `npm audit --omit=dev` reports 0. Patched same-major `semver`, `ws`, Vite, follow-redirects, ip-address, js-yaml, nanoid, postcss and source-map-js via audited lockfile overrides. Remaining advisories are Vitest/@vitest-mocker and the PM2 proxy/basic-ftp dependency chain. npm 10.9.9 returned an internal `Cannot read properties of null (reading 'edgesOut')` error for compatible Vitest/PM2 update attempts; these packages were left unchanged. Vite’s critical development-server advisory is resolved.
- **Mobile dependencies:** current mobile audit reports 13 advisories (2 moderate, 11 high); `--omit=dev` reports the same count because Expo bundles CLI/config/prebuild tools as dependencies. The advisory paths reviewed are Expo tooling, not evidence of vulnerable JavaScript in a built app. npm’s suggested Expo 52 downgrade would leave the selected SDK 58 line and was not applied. No APK was built.
- **Verification:** backend typecheck passed; focused backend run passed 170 tests with 3 skipped; full backend run passed 389 tests with 4 skipped. Mobile typecheck and 5 focused tests passed. `git diff --check` is recorded after the final doc update below.
- **B6-B readiness:** local API and backend integration are ready for manual acceptance over loopback. The Android app has not been tested on a device. Final remote software-development release remains blocked on the OS isolation/command approval integration, manual phone acceptance, provider terms clarification, and the seven development/operations advisories.

### Phase 2 (B7-B10) implementation record — 2026-12-23

Status below distinguishes code present from capabilities verified on this host. **No B7-B10 batch is fully accepted** because mandatory secure execution and authenticated preview prerequisites are unavailable. Existing B0-B6-A work and all prior completion records are retained.

#### B7 — Secure execution, terminal and file manager

1. **Implemented features:** Added an exact-command approval broker interface with a versioned npm/pnpm/yarn test/build/dev allowlist, project-path binding, project write lock, heavy-task admission hook, timeout argument, cancellation signal and streaming output contract. It refuses execution unless an injected OS sandbox reports ready. Existing Claude/Codex task queue remains read-only. Added authenticated project file list/read/create/edit/move/delete APIs, bounded text content, optimistic size checks, Git metadata and secret-path denial, symlink/junction checks, redacted file responses, and persistent approval gates for move/delete. Mobile has project file browsing/edit/create/move/delete and an execution screen that shows why AI edit, command execution and terminal are unavailable.
2. **Changed files:** `src/execution/ApprovedCommandBroker.ts`, `src/execution/__tests__/ApprovedCommandBroker.test.ts`, `src/files/FileManager.ts`, `src/files/__tests__/FileManager.test.ts`, `src/api/contracts.ts`, `src/api/services.ts`, `src/api/routes/index.ts`, `src/api/LocalApiServices.ts`, `src/api/server.ts`, API test fixture, `mobile/src/contracts.ts`, `mobile/src/api/client.ts`, `mobile/app/(tabs)/files.tsx`, `mobile/app/(tabs)/execution.tsx`, and tab navigation.
3. **Test results:** Focused security/API tests passed; final full backend run passed 410 tests with 4 skipped. Backend and mobile typechecks passed. File manager junction/path regression passed on Windows. No test grants write access to an AI CLI.
4. **Actual runtime verification:** File APIs and broker behavior were exercised through tests. No sandboxed command or remote terminal was started. A native app startup retry failed before application code ran because Node reported `uv_os_get_passwd returned ENOMEM`; local API composition/injection tests pass. The earlier B6-A startup result predates these changes.
5. **Restricted capabilities:** AI code editing and command execution are disabled. Claude is still launched without write tools and Codex stays read-only. No controller-to-CLI per-command approval bridge exists. Remote terminal is disabled; no PTY, reauthentication or interactive session manager is installed. Mobile reports these states. File APIs operate on text; binary file transfer is not supported.
6. **Security risks:** Node child-process restrictions are not OS isolation. The broker deliberately fails closed without an OS adapter. Filesystem path checks reject traversal, `.git`, secret-like names and links, but do not defend against an attacker racing a link replacement between validation and filesystem operation. A privileged terminal would bypass application Git approval controls and remains disabled.
7. **Required manual setup:** Provision and validate a supported per-project Windows sandbox (filesystem, process and network restrictions) or Ubuntu isolation worker, then implement/sign its adapter and integrate Claude/Codex permission prompts with the approval broker. Install a supported PTY helper and define reauthentication/session policy before terminal enablement.
8. **Remaining blockers:** No OS sandbox, agent approval bridge, real command executor or remote terminal. B7 is incomplete.
9. **Phase 3 readiness:** Not ready.

#### B8 — Docker and runtime management

1. **Implemented features:** Added a portable Docker CLI health, container, Compose project, resource usage, bounded logs and lifecycle adapter; approval-gated project start/stop/restart; project runtime definition storage; default one active project environment and one heavy build admission; persistent runtime history and API audit; unused exited/dangling cleanup with a second independent approval for volumes; and mobile runtime/resource/cleanup screens. Compose files are constrained to a project and checked for host privilege, host namespace, unsafe bind, include/extends, device, and external env/config file patterns.
2. **Changed files:** `src/runtime/DockerRuntimeAdapter.ts`, `src/runtime/RuntimeService.ts`, `src/runtime/validateComposeSafety.ts`, runtime tests, `src/store/migrations.ts`, `src/api/services.ts`, `src/api/LocalApiServices.ts`, `src/api/routes/index.ts`, `mobile/src/api/runtime.ts`, `mobile/app/(tabs)/runtime.tsx`, and tab navigation.
3. **Test results:** Docker lifecycle/approval and Compose security fixtures passed; included in the final 410-pass/4-skip backend run. Backend and mobile typechecks passed.
4. **Actual runtime verification:** Docker is not installed on this Windows PC. The Docker adapter was exercised with fixtures/mocks only. No container was started, stopped or removed.
5. **Restricted capabilities:** Docker operations return unavailable until Docker CLI and daemon exist. Cleanup candidates are limited to Docker-reported exited/dangling resources and are rechecked before removal. Persistent volumes are never removed without their separate approval. Compose resource updates are applied after start/restart, so a short interval can occur before configured CPU/RAM limits take effect.
6. **Security risks:** Docker daemon access can execute untrusted images and has host-level consequences. Starting a reviewed Compose project remains a privileged action; container networking and application behavior are not sandboxed by the controller. Compose checks cover documented host escape surfaces implemented here, not every Docker daemon or third-party plugin vulnerability.
7. **Required manual setup:** Install and configure Docker Desktop/Engine yourself, with an isolated daemon and appropriate resource policy. No Docker, WSL or Hyper-V installation was performed.
8. **Remaining blockers:** Actual Docker behavior and resource accounting were not verified. User-supplied Compose files must be reviewed and explicitly approved before start. B8 is implemented with fixture verification but not runtime-accepted.
9. **Phase 3 readiness:** Not ready for deployment; host Docker setup and live manual validation remain.

#### B9 — Live preview and environment management

1. **Implemented features:** Added an AES-256-GCM environment vault with names-only listing, project/name associated data, a separately supplied 32-byte key provider, persistent ciphertext schema and redacted API responses. Added preview lifecycle with idle timeout, explicit stop and process stop callback, but it requires an injected OS isolation/gateway worker. Mobile has preview status/control and environment screens.
2. **Changed files:** `src/preview/EnvironmentVault.ts`, `src/preview/PreviewService.ts`, their tests, `src/store/migrations.ts`, `src/api/services.ts`, `src/api/LocalApiServices.ts`, `src/api/routes/index.ts`, `mobile/src/api/runtime.ts`, `mobile/app/(tabs)/preview.tsx`, and tab navigation.
3. **Test results:** Vault encryption/authentication and fail-closed preview tests passed; API fixtures, full 410-pass/4-skip backend suite and mobile typecheck passed. Mobile tests passed 5/5.
4. **Actual runtime verification:** No preview process or gateway was started. Preview status reports unavailable. Encryption behavior is tested, but no production key was provisioned and no value was stored on this host.
5. **Restricted capabilities:** Preview/build/start commands are disabled. No authenticated gateway, dynamic port proxy, process ownership persistence or restart recovery is wired. Project start/build/test definitions are not yet configurable through the API. Environment writes fail closed until a key is configured.
6. **Security risks:** A gateway must authenticate every preview request and prevent direct public-port access before execution can be enabled. The key must be protected separately by the operator and excluded from child process environments. Neither host-level key protection nor preview access control is verified here.
7. **Required manual setup:** Provision a protected 32-byte encryption key through the host service manager, provision the OS-isolated preview worker and authenticated gateway, and add durable process ownership/recovery before enabling preview.
8. **Remaining blockers:** Required preview gateway, start/build/test configuration, secure key provisioning and process recovery are incomplete. B9 is incomplete.
9. **Phase 3 readiness:** Not ready.

#### B10 — GitHub, GitLab and advanced Git

1. **Implemented features:** Added provider-neutral GitHub/GitLab adapters using the official `gh` and `glab` CLIs and their own auth stores; provider status, repository list/create, PR/MR list/detail/create/merge APIs; and mobile provider/repository/request controls. Mutations call the persistent approval broker with provider, operation, target and exact arguments. Existing Git project APIs/mobile screens continue to list/create/switch/delete branches and clone repositories.
2. **Changed files:** `src/gitproviders/{types,CliProviderAdapter,GitProviderService,index}.ts`, provider fixture tests, `src/api/services.ts`, `src/api/LocalApiServices.ts`, `src/api/routes/index.ts`, `mobile/app/providers.tsx`, and a Projects screen entry point.
3. **Test results:** Provider fixture tests passed 5/5; backend and mobile typechecks passed; provider tests are included in the 410-pass/4-skip full backend run. No real provider mutations were performed.
4. **Actual runtime verification:** No GitHub/GitLab remote mutation was attempted. Adapter behavior was fixture-tested only. GitLab CLI/auth was not verified; host audit inventory reports `glab` absent.
5. **Restricted capabilities:** Provider operations are unavailable unless the official CLI is installed and signed in. API calls wait for explicit approval before mutations; no credential file is read or returned.
6. **Security risks:** Provider CLI command behavior is not live-verified, especially GitLab version-specific flags. Provider CLIs execute with the controller OS user’s permissions and may access their own official auth stores, but the controller does not extract tokens.
7. **Required manual setup:** Install `gh` and/or `glab` and complete each official CLI login flow on the controller host. Confirm intended remote subscription-backed provider execution is permitted before enabling any such AI relay.
8. **Remaining blockers:** Live read behavior and provider CLI compatibility need manual verification. No external mutations were used for acceptance.
9. **Phase 3 readiness:** Not ready for unattended or VPS use; manual provider setup and validation remain.

#### Cross-batch verification and handover

- **Backend:** `node node_modules/typescript/bin/tsc --noEmit` passed. Full backend suite: 59 files passed, 4 skipped; 410 tests passed and 4 skipped (414 total). Focused B7-B10 API/security/runtime/provider/vault tests passed.
- **Mobile:** Expo TypeScript check passed. Mobile test suite: 1 file, 5 passed. No APK or EAS build was run; no physical-device acceptance was performed.
- **Native startup/API:** The post-change native app process could not start because the host returned ENOMEM from Node `os.userInfo` in the tsx bootstrap. Service/API integration tests passed. No Docker runtime or preview was available. Existing baseline startup evidence is from B6-A and is not a post-Phase-2 startup verification.
- **Dependencies:** No dependency was added or upgraded for B7-B10. Backend and mobile `npm audit` calls both failed at the npm registry audit endpoint. Last available advisory inventory remains backend 7 (2 moderate, 5 high; production-only 0) and mobile 13 (2 moderate, 11 high; Expo toolchain exposure). The current network attempt did not refresh those counts.
- **Diff integrity:** `git diff --check` passed during integration. No repository commit, push, merge, APK/EAS build, VPS action, Docker installation or real provider mutation was performed.
- **Overall status:** Phase 2 is **partially implemented and not accepted**. B7 secure AI write/command and terminal prerequisites and B9 authenticated preview prerequisites remain blocked. Stop here; do not start Phase 3 without owner approval and completion of the listed blockers.

## 0. Context and rules

- Repo `C:\Projects\ai-controller`, branch `feature/ai-controller-v2`. TypeScript, CommonJS, `module: NodeNext`, source in `src/`, tests `src/**/*.test.ts` (vitest). Node 22.24. Windows now, Ubuntu later.
- Composition root: `src/index.ts`. Flow: transport → `ExecutionPipeline.run(PipelineRequest)` → `ExecutionStateTracker` → `MemoryRecordingControllerCore` → `ApprovalEngine` → `ControllerCore` → `TaskPlanner` → workflows. Queries: `IApplicationService`.
- Single operator. Telegram stays working and optional. No rewrites; extend behind existing interfaces. Do not extend `plan*`, `scheduling`, `strategy`, `autonomy`, `recommendations`.
- Never read, copy or log CLI credential files or tokens. No automatic account rotation.
- No commit, push, merge or deploy unless the owner asks. Adding dependencies needs the owner's approval (list in §2 B1).
- Verification per batch: `npx tsc --noEmit` plus that batch's tests only (`npx vitest run <paths>`). Full suite once at each integration point. No E2E automation.
- Baseline: typecheck passes; 340/342 tests (2 CRLF failures, fixed in B0).

## 1. Scope

**MVP:** safe Windows baseline; API with device pairing; SQLite; Claude + Codex chat with streaming, resume, cancel, retry; account profiles; register/clone projects; git status/diff/commit/push/PR with approvals; read-only CPU/RAM/disk with the block thresholds; Android app for these; sideloadable APK.

**Later:** terminal, file manager, service/Docker control, preview, idle shutdown, project env vars, GitLab, PR/MR merge, push notifications, quota display, VPS deployment.

**Timeline:** 2–3 days is tight but plausible for the MVP if B2–B5 run in parallel; if it slips, cut in this order: Codex resume, clone from URL, resource screen. The "Later" list does **not** fit in that window.

## 2. Batches

Dependency order: `B0 → B1 → (B2 ∥ B3 ∥ B4 ∥ B5) → B6`. Only the integrator edits `src/index.ts` and `package.json`.

### B0 — Safety and Windows baseline (serial)

1. **CLI launch.** New `src/process/resolveCli.ts`, `src/process/killTree.ts`, `src/process/childEnv.ts`.
   - Command is an argv array. Windows: run `claude.exe` from `<npm prefix>/node_modules/@anthropic-ai/claude-code/bin/`; run Codex as `process.execPath <npm prefix>/node_modules/@openai/codex/bin/codex.js`. Linux: PATH lookup. Allow override in `config/claude.yaml`.
   - Never `shell: true`. Prompt goes through **stdin**, not argv.
   - Kill the process tree (`taskkill /T /F`; Linux `detached` + `process.kill(-pid)`).
   - Child env: copy, then delete `TELEGRAM_*`, `AIC_*`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY` unless the selected profile sets them.
   - Use in `claude/ClaudeProcessRunner.ts`, `claude/ClaudeAdapter.ts`, `startup/EnvironmentValidator.ts`.
2. **Ref injection.** New `git/validateRef.ts`: reject leading `-`, whitespace, control chars; commit hashes must match `^[0-9a-fA-F]{4,40}$`. Apply in `git/GitAdapter.ts` (not only the parser) for rebase, merge, switch, create-branch, show, diff; add `--end-of-options` where git accepts it. Show the ref in the approval prompt (`gitorchestration/CommandOrchestrator.ts`).
3. **Autonomy off.** Add `autonomy.enabled` (default `false`) to `config/controller.yaml`, `config/types.ts`, `config/validators.ts`. When false do not construct-and-start `AutonomousExecutionWorker` or `AutonomousPlanRecordingWorker` (`index.ts` ~595-614).
4. **Unique approvals.** `telegram/TelegramApprovalProvider.ts`: each gate gets a random approval ID used in callback data (keep within Telegram's 64-byte limit); map ID → chat; clear the keyboard once settled; unknown ID replies "expired".
5. **Portable config.** `YamlConfigLoader`/`ConfigService`: allow `AIC_CONFIG_DIR` override and `${VAR}` in paths; `RepositoryRegistry.load` skips and logs an invalid entry instead of failing. Commit `*.example.yaml` only for machine-specific files after the owner agrees.
6. **Git hardening.** `git/GitCommandRunner.ts`, `github/GithubCommandRunner.ts`: `GIT_TERMINAL_PROMPT=0`, timeout, 16 MB buffer, clean env.
7. **Redaction.** New `src/security/redact.ts` (bot tokens, `ghp_/github_pat_/glpat-`, `sk-`, bearer headers, URL credentials, `KEY=value` for secret-like names). Apply to errors, logs, chat output and everything later persisted.
8. **Tests.** In `git/__tests__/WorkingTreeService.test.ts` set `core.autocrlf=false` in the temp repo.

**Accept:** full suite green on Windows; `/rebase --exec=x` and `/show --output=x` rejected with tests; a real Claude prompt runs from the app on Windows (manual); cancel leaves no child process; old approval button cannot settle a new request; no autonomous worker starts by default.

### B1 — Contracts and foundations (serial, small; unblocks parallel work)

Dependencies to request: `fastify`, `@fastify/websocket`. SQLite is built-in `node:sqlite` (no native build; it may print an experimental warning).

- `src/api/contracts.ts`: all DTOs and events from §3 (the mobile app copies this file).
- `src/agents/types.ts`:
  ```ts
  interface AgentRunner {
    readonly provider: "claude" | "codex";
    run(r: { prompt: string; cwd: string; env: NodeJS.ProcessEnv; sessionId?: string;
             mode: "read" | "edit"; signal: AbortSignal }): AsyncIterable<AgentEvent>;
  }
  type AgentEvent =
    | { type: "session"; sessionId: string }
    | { type: "text"; text: string }
    | { type: "tool"; name: string; summary: string }
    | { type: "usage"; inputTokens?: number; outputTokens?: number }
    | { type: "done" } | { type: "error"; message: string };
  ```
- `src/store/{Database.ts,migrations.ts}`: tables in §3, WAL, `user_version` migrations. File in `AIC_DATA_DIR` (outside any project).
- `src/approval/ApprovalBroker.ts` implementing `IApprovalProvider` + the gate-delivery and canceller interfaces now provided by `TelegramApprovalProvider`: persists to `approvals`, emits events, one ID per gate, 15 min expiry, first decision wins; channels (API, Telegram) subscribe. Pending rows become `expired` on startup.
- `src/events/EventBus.ts`: publishes and persists with a monotonically increasing `seq`.

**Accept:** broker and store unit tests; two concurrent gates settle independently; Telegram approve/deny still works.

### B2 — Agents, profiles, conversations (parallel)

Files: `src/agents/{ClaudeRunner,CodexRunner,ProfileService,ConversationService,TaskQueue}.ts`, `src/agents/__tests__/`.

- Claude: `-p --output-format stream-json --verbose --include-partial-messages --permission-mode <plan|acceptEdits>`, first turn `--session-id <uuid>`, later `--resume <id>`; env `CLAUDE_CONFIG_DIR=<profile dir>`. Never use `bypassPermissions` or `--allow-account-switch`.
- Codex: `codex exec --json -s <read-only|workspace-write> -` with `cwd` = project; later `exec resume <id>`; env `CODEX_HOME=<profile dir>` (create it first). Check `codex exec resume --help` for accepted flags and confirm the sandbox mode still applies.
- Capture one real JSONL fixture per CLI (small prompt, throwaway folder) before writing parsers; redact it.
- Profiles: create/list/delete metadata; status from `claude auth status` / `codex login status` (return only logged-in yes/no and label). Sign-in is done by the operator on the host: show the exact command with the env var set. A conversation is bound to one profile; switching profile starts a new CLI session.
- Queue: max 2 AI tasks globally, 1 writer per project; cancel, retry, history; running tasks become `interrupted` on restart.
- Existing `analyze/implement/...` commands keep working via `ClaudeAdapter`; they must take the same per-project lock.

**Accept:** streaming, resume after server restart, cancel kills the tree, third task queues, two Claude profiles keep separate sessions, parser tests from fixtures.

### B3 — Projects and git operations (parallel)

Files: `src/projects/{ProjectService,pathGuard,ProjectLock}.ts`, adapt `repositories/RepositoryRegistry.ts`, extend `github/GithubAdapter.ts` only if needed.

- Registry backed by SQLite, seeded once from `repositories.yaml`; still implements `IRepositoryRegistry`; `refresh()` after changes.
- Register existing folder or clone (`git clone -- <url> <dir>`, https/ssh only) into `AIC_PROJECTS_ROOT`. Archive hides. Remove requires approval and, by default, unregisters only; deleting files is a separate approval and only inside the root.
- `pathGuard`: `realpath` containment, reject `..`, symlink/junction escape, case-insensitive compare on Windows.
- Always pass `repositoryId` explicitly from the API; never rely on the active repository.
- Gate through the broker: push, merge, create PR, discard, remove, rebase, force operations. `create-pull-request` added to `approval.require_before`.
- Fix the three `correlationId: repositoryId` call sites (`recovery/RepositoryRecoveryWorkflow.ts`, `gitengines/ConflictResolutionEngine.ts`, `undo/SafeUndoFramework.ts`) to pass a real request context.

**Accept:** clone/register/archive work; escape attempts rejected in tests; push and PR cannot run without approval.

### B4 — API server, auth, resources (parallel)

Files: `src/api/{server,auth,routes/*,ws}.ts`, `src/resources/ResourceMonitor.ts`.

- Bind `127.0.0.1` by default. Remote access only via Tailscale Serve (HTTPS). No public port.
- Pairing: host prints a one-time 8-digit code (10 min, 5 attempts) → `POST /v1/pair` returns a random 32-byte token; store only SHA-256; revocable. All other routes and the socket require it; rate-limit failures. Never put tokens in URLs.
- Routes call `IApplicationService`, `ExecutionPipeline`, B2/B3 services; no business logic in routes. Request schemas on every route; body limit; redacted error envelope.
- Long operations return `202 {taskId}` immediately.
- Resources: sample on request plus every 30 s only while a client is connected (`os`, `fs.statfs`; CPU from `os.cpus()` deltas). RAM ≥75% warn, ≥90% reject new heavy tasks; disk ≥80% warn, ≥90% reject clone/build. Configurable.
- Audit table: who (device), what, target, result, time.

**Accept:** unauthenticated requests get 401; revoked token fails; socket reconnect with `?since=<seq>` replays missed events; threshold tests with a fake sampler.

### B5 — Android app (parallel, against contracts)

Files: new `mobile/` (Expo, own `package.json`; exclude from root `tsc`/vitest). Libraries: `expo-router`, `expo-secure-store`; plain `fetch` and `WebSocket`.

Screens: Pair · Projects · Chat (provider/profile picker, stream, cancel/retry) · Changes (status, diff, commit, push, PR) · Approvals (badge + detail showing exact action, project, branch/ref) · Tasks · Status.

Token only in SecureStore. Authenticate the socket with a first `auth` message. Render output as text, never as HTML.

**Accept:** each screen works on a physical phone via Expo Go; reconnect after app background restores state.

### B6 — Integration and APK (serial)

- Wire in `index.ts`: store, broker, event bus, agents, projects, API (`api.enabled`), Telegram optional (construct its objects only when enabled).
- `mobile/eas.json` preview profile with `android.buildType: "apk"`; build with EAS (needs an Expo account; owner signs in). Install by sideload.
- Update `README.md`; add `docs/v2-setup.md` (profiles, Tailscale, pairing).

**Accept:** §4 checklist passes; full suite and typecheck pass.

## 3. Contracts

### REST (`/v1`, bearer token except `pair`)

| Method and path | Purpose |
|---|---|
| `POST /pair`, `GET/DELETE /devices` | Pairing and revocation |
| `GET /health`, `GET /resources` | Status |
| `GET/POST /profiles`, `DELETE /profiles/:id`, `GET /profiles/:id/status` | Accounts |
| `GET/POST /projects`, `POST /projects/:id/archive`, `DELETE /projects/:id` | Projects |
| `GET /projects/:id/status`, `/diff?path=`, `/log`, `/branches` | Git reads |
| `POST /projects/:id/git/{commit,push,branch,switch,merge,sync,discard,pr}` | Git actions (202) |
| `GET/POST /conversations`, `GET /conversations/:id/messages`, `POST /conversations/:id/messages` | Chat (202) |
| `GET /tasks`, `GET /tasks/:id`, `POST /tasks/:id/{cancel,retry}` | Queue |
| `GET /approvals`, `POST /approvals/:id {decision}` | Approvals |

Errors: `{ error: { code, message } }`. Lists: `?limit=&before=`.

### WebSocket `/v1/ws`

Client: `{type:"auth",token,since?}`. Server: `{seq,type,at,taskId?,projectId?,data}` with types `task.status`, `agent.text`, `agent.tool`, `agent.usage`, `approval.requested`, `approval.resolved`, `resource.sample`, `error`. Batch `agent.text` about every 100 ms.

### SQLite tables

`devices(id,name,token_hash,created_at,revoked_at)` · `profiles(id,provider,label,config_dir,created_at)` · `projects(id,name,path,default_branch,remote_url,archived_at)` · `conversations(id,project_id,profile_id,cli_session_id,title,created_at)` · `messages(id,conversation_id,role,content,created_at)` · `tasks(id,kind,project_id,conversation_id,status,input,error,created_at,started_at,ended_at)` · `events(seq,task_id,type,data,at)` · `approvals(id,task_id,action,detail,status,created_at,expires_at,decided_by)` · `audit(id,at,actor,action,target,result)`

Keep existing JSONL memory/journal for the MVP. Prune `events` older than 30 days.

## 4. Manual test checklist

- [ ] Server starts on Windows with autonomy off and Telegram disabled.
- [ ] Phone pairs; wrong code fails; revoked device is rejected.
- [ ] Two Claude profiles and one Codex profile show correct sign-in status.
- [ ] Chat streams on both providers; follow-up remembers context, also after server restart.
- [ ] Cancel stops output and leaves no `claude`/`codex` process in Task Manager.
- [ ] Third concurrent task queues; second writer on one project waits.
- [ ] Register and clone a disposable repo; path `..\..` is rejected.
- [ ] Edit → diff → commit → push asks approval; Deny leaves the remote unchanged.
- [ ] Approval expires after 15 minutes; an old one cannot be reused.
- [ ] A fake token in a file does not appear in logs, database or app output.
- [ ] Airplane mode on/off: app reconnects without duplicated or missing text.
- [ ] Lowered thresholds block a new task with a clear message.
- [ ] Telegram `/status` and an approval still work when enabled.
- [ ] APK installs and connects over mobile data through Tailscale.

## 5. After the MVP (in order)

1. **VPS deployment:** systemd unit instead of PM2 (removes its advisories), dedicated non-root user, backups, log limits. Separate OS users per profile/project for real isolation.
2. **Files:** `src/files/` with `pathGuard`; list/read/write with size limits and secret-file warnings.
3. **Terminal:** PTY (`node-pty` or a prebuilt fork; check Linux build needs), off by default, re-authentication, idle timeout, audit. A terminal bypasses all approval gates; say so in the UI.
4. **Runtime:** `src/runtime-services/` with per-project service definitions approved by the operator; `docker compose` start/stop/logs on demand; never `down -v` without its own approval; one active environment; one heavy build.
5. **Preview:** authenticated proxy or `tailscale serve`; 30-minute idle stop.
6. **GitLab** (`src/gitlab/` via `glab` or REST) and PR/MR merge behind approval.
7. Per-project encrypted env vars; push notifications; Codex app-server for interactive approvals and rate limits; dependency updates.

## 6. Known limits of the MVP

- AI agents run as your OS user: project path checks protect the API, not against the agent itself. Use only trusted repositories.
- Agents cannot ask for per-command approval mid-run; they run with fixed permission/sandbox modes.
- Claude subscription use through a remote front end is subject to Anthropic's terms (audit §9).

## 7. Phase 2.5 — Infrastructure and blocker resolution (2026-12-23)

This record adds host diagnostics and a setup proposal. No software was installed; no Windows features, virtualization settings, permissions, or host-wide configuration were changed. Phase 2 remains partially implemented and not accepted.

### Host diagnostics and startup

- Registry reports `Windows 10 Pro`, `Professional`, `26H2`, build `26300.10251`, client installation. WMI and `systeminfo` were denied in this execution context, so the marketed Windows release and hardware virtualization/SLAT status are not independently confirmed. Do not treat build labels alone as proof that Docker requirements are satisfied.
- 8 logical CPUs; Node reports 15.83 GiB total RAM and 6.02 GiB free at sampling. Windows memory counters showed about 6.19 GiB available and about 3.56 GiB commit headroom. C: had 127.26 GiB free of 237.46 GiB. Physical exhaustion does not explain the Node failure.
- Node `v22.24.0`, npm `10.9.9`, project tsx `4.23.1`. `os.homedir()` and `os.tmpdir()` worked; `os.userInfo()` alone failed with `ERR_SYSTEM_ERROR: uv_os_get_passwd returned ENOMEM`.
- The effective process identity was `TAIJUL-SIR-PC\CodexSandboxOffline`. A read-only token/profile API probe found no resolvable profile directory for that token (Win32 error 122, returned required-size count 0). Root cause: profile lookup failure for the Codex sandbox token, surfaced through libuv as the generic `ENOMEM`; it is not evidence of RAM exhaustion.
- `tsx` calls `os.userInfo()` during CLI startup to derive its temporary cache name. A narrowly scoped Windows-only preload was added at `scripts/windows-userinfo-fallback.cjs` and the `dev` script uses it. It preserves the original OS call and falls back only on the exact `uv_os_get_passwd` error. The fallback is for the tsx development process tree; it does not grant or claim OS isolation.
- The backend reached `AI Controller V2 API listening at http://127.0.0.1:47899` with this workaround. A loopback HTTP health request from the sandbox failed to connect even while Windows reported the listener, so API response reachability is unverified in this sandbox. Test processes were stopped. This is a startup recovery to the listen stage, not a fully verified API smoke test.

### Installed capabilities and constraints

- Claude Code `2.1.357`; Codex CLI `0.180.0`. Claude exposes permission modes and prompt hooks, but native Windows does not support Claude's OS sandbox. Run Claude in WSL2/Linux for its built-in sandbox, with unsandboxed fallback disabled and sandbox startup failure treated as fatal.
- Codex help on this installed version exposes `read-only`, `workspace-write`, and `danger-full-access` modes, approval controls, and a native Windows sandbox command. The CLI warned that it could not create PATH aliases because its home directory was unavailable in the sandbox. The native sandbox has not been configured or verified here. Do not treat CLI permission prompts or workspace-write alone as the app's OS boundary; the app still needs an adapter to `ApprovalBroker`, policy-enforced scope, and tests against bypass.
- No Docker CLI/runtime, WSL distribution, `glab`, `adb`/fastboot, Tailscale, or PTY package was detected. GitHub CLI is installed at `C:\Program Files\GitHub CLI\gh.exe`. No Android device was attached. WSL status reports not installed. Windows feature and firmware virtualization checks were blocked by elevation/access policy.
- No `node-pty` or ConPTY wrapper exists in the project dependencies. Windows provides ConPTY on supported modern Windows versions, but a maintained Node binding and lifecycle/audit integration still need to be added and tested. Interactive terminal remains disabled.

### Recommended architecture

Use one isolated Linux execution worker on WSL2 first, then reuse the same worker design on the Ubuntu VPS. Keep the API, SQLite, device auth, approvals, audit log, project locks, and resource admission in the existing controller. Launch each provider only inside the worker with an explicit project mount, fixed environment, timeout, output streaming, and process-group cancellation. Claude can use its Linux/WSL2 sandbox; configure it to fail closed when sandbox setup fails. Use Codex's Linux sandbox/approval controls in the same worker. Validate both with filesystem and process escape tests before enabling write mode.

The worker boundary must deny host profile, credential, and unrelated project access. Disable WSL Windows-drive automount and Windows interop for the worker where possible; do not bind-mount `/mnt/c` or host home. Prefer a disposable per-task rootless container or equivalent user/mount/network namespace with only the project, required toolchain, and narrowly injected provider credentials. Mount `.git` read-only to AI processes. Run sensitive Git actions in a separate broker-owned process after persistent approval, because a privileged interactive terminal can bypass application Git gates. Terminal stays off by default, has explicit reauthentication, restricted worker scope, idle expiry, auditing, redaction, and process-tree cleanup.

Native Windows Codex sandbox is a possible later adapter, but it does not solve Claude parity and was not verified here. Windows AppContainer/job-object isolation would require a purpose-built worker and policy testing; Node subprocess restrictions are not a boundary. WSL2 adds a Linux kernel and a VM-like guest while using less operational divergence than separate Windows-specific and Ubuntu implementations. Rootless Linux containers add setup and storage but make per-task/project isolation easier to reason about. On VPS, use a dedicated non-root worker account, systemd-managed services, and equivalent mount/namespace restrictions.

Keep development servers bound to worker loopback/private bridge only. Expose them through an authenticated controller preview route, and expose the controller to the phone over a private tailnet using HTTPS/Tailscale Serve; never use Funnel or publish development ports. Encrypt project environment values with a random data-encryption key whose wrapping key is protected by Windows DPAPI/Credential Manager on Windows and a root-only systemd credential/secret store on Ubuntu. The current environment-key approach is not a finished protected provisioning system and must not be enabled until that is implemented.

### Prerequisites and setup proposal (not executed)

**Mandatory for remote AI edit/build/preview:** WSL2 + Ubuntu, firmware virtualization enabled, isolated worker boundary with both provider CLIs and fail-closed sandboxing, approval-broker integration, secure provider authentication, protected encryption-key provisioning, authenticated private connectivity, and worker-level port/process/resource controls. A package install alone does not satisfy these controls.

**Optional or capability-specific:** Docker Desktop for Docker/Compose runtime screens; `node-pty`/ConPTY binding for the separate remote-terminal feature; GitLab CLI only if using GitLab's CLI integration (REST provider integration is an alternative); Android Platform Tools only for USB device forwarding (Tailscale may serve the remote phone connection); Tailscale is the proposed private connectivity option, with an equivalent private VPN acceptable.

The following are proposals for a later approved setup window. None has been run:

```powershell
# Admin PowerShell; installs WSL and Ubuntu, enables required Windows features;
# Microsoft says a restart is required. Do not run until approved.
wsl.exe --install --distribution Ubuntu

# After Ubuntu's first-run account setup; install isolation primitives/toolchain.
# Run inside Ubuntu, not PowerShell:
sudo apt update
sudo apt install -y bubblewrap socat build-essential python3 git

# Optional Docker Desktop (requires WSL2 or another supported backend).
winget.exe install --exact --id Docker.DockerDesktop

# Optional Tailscale private connectivity (then complete the official sign-in flow).
winget.exe install --exact --id Tailscale.Tailscale
# After install/sign-in; private tailnet TLS proxy to the loopback controller only:
tailscale.exe serve --https=443 http://127.0.0.1:47831
# Verify configuration/status; never invoke tailscale funnel:
tailscale.exe serve status

# Optional Android Platform Tools: install the official Platform Tools archive,
# add its extracted directory to PATH, then connect a trusted USB device.
adb.exe devices
adb.exe reverse tcp:47831 tcp:47831

# Optional PTY binding in the backend project (requires native dependency review/build):
npm install node-pty
```

WSL2 feature enablement/install requires administrator PowerShell and a reboot; hardware virtualization may need a separate BIOS/UEFI change and another reboot, which cannot be determined from this sandbox. Docker Desktop installation and backend selection may require admin rights depending on installer mode; WSL2-backed Linux containers require WSL2 and firmware virtualization. Tailscale installation on Windows may require admin approval for its service/driver, followed by account authorization; no restart is assumed unless its installer requests one. ADB requires no Windows feature toggle but the phone owner must enable Developer Options/USB debugging and accept the device trust prompt. `node-pty` may use a prebuilt ConPTY binary; if unavailable, building it can require Visual Studio C++ Build Tools/Windows SDK and admin installation. GitLab CLI is optional and has no setup command recorded pending choice of official CLI versus REST implementation.

Before allocating the WSL worker, cap WSL resources in `%USERPROFILE%\.wslconfig` (example only: 4 processors, 5 GiB memory, 2 GiB swap), then run `wsl.exe --shutdown` for the setting to take effect. Do not put project secrets in WSL-mounted Windows paths. Current disk has about 127 GiB free; reserve at least 60 GiB for Ubuntu, toolchains, Docker images and disposable build data, with explicit cleanup approvals and no volume deletion.

Planning budget on this 16 GiB host: controller/API/mobile tooling 1–2 GiB; isolated worker plus one ordinary build 4–6 GiB; Docker daemon/build cache up to another 2–4 GiB when active. Enforce one heavy build and at most one active project environment. The current available-memory sample is about 6 GiB, so cap WSL to 4–5 GiB and do not run simultaneous heavy Docker and AI builds until observed headroom supports it. A future VPS should target at least 8 vCPU, 16 GiB RAM and 150 GiB SSD for a single active environment/build; a smaller 4 vCPU/8 GiB/100 GiB host may run a constrained single worker but leaves less headroom.

### Dependency security findings

- A fresh npm audit could not be completed because the registry advisory request was denied with `EACCES`; no advisory count was refreshed. npm audit normally requests advisory data from the configured registry.
- Existing inventory remains backend 7 advisories (2 moderate, 5 high; production-only 0) and mobile 13 (2 moderate, 11 high), from the last available run. These counts are not a current scan.
- Backend has Vitest and `@vitest/mocker` 4.1.10. GHSA-82fw-gwwq-j7x9/CVE-2026-84373 affects this line through 4.1.10 and is fixed in 4.1.11. It is a development/test-server file-read exposure, not a production dependency issue. A same-major patch is a compatible candidate, but update and focused tests are deferred until registry access is available.
- Expo SDK 58 dependency reports include development-toolchain `glob`/`minimatch` advisories; Expo's public tracking describes these as local CLI/dev-server tooling rather than shipped production app runtime, with SDK 58 fixes tracked upstream. Keep SDK 58; refresh the lockfile audit when registry access is available and apply only compatible Expo-supported patches.
- Current backend production-only audit count was zero in the last available run. Keep development/build-tool findings distinct from shipped runtime exposure. PM2's previously reported transitive chain is development/operations tooling; no new version was fetched or installed during this diagnostic.

### Recommended implementation order and gate

1. Owner approves WSL2/Ubuntu and virtualization setup; verify firmware, WSL version, resource cap, and Ubuntu launch.
2. Build the isolated worker and prove filesystem/process/credential boundaries, fail-closed provider sandbox startup, cancellation, output streaming, lock and admission behavior. Integrate Claude/Codex with brokered decisions; keep sensitive `.git` writes outside the worker.
3. Add PTY terminal separately with explicit authorization and ensure its elevated capabilities are clearly disclosed; keep it disabled by default.
4. Provision protected encryption-key storage; then enable project environment values and authenticated preview gateway with private Tailscale access.
5. Install Docker only if runtime management is still wanted on this host; verify via adapter fixtures first and actual runtime tests after setup. Keep volume deletion separately approved.
6. Restore registry access, apply compatible dependency fixes, and run the requested focused and integration verification. Complete B7/B8/B9/B10 records only against actual requirements and runtime evidence.

**Phase 2.5 status:** diagnostic complete. Backend startup workaround reaches the listen log, but HTTP smoke verification is blocked by sandbox loopback isolation. WSL2/isolated worker, private remote connectivity, protected encryption key, PTY, Docker and physical-phone connectivity remain unconfigured. Do not start Phase 3; Phase 2 remains not accepted.

## 8. Phase 2.5A — WSL preparation and secure worker (2026-12-23)

This is implementation preparation only. No WSL, Linux distribution, package, Windows feature, firmware setting, or host permission was changed. AI edit mode, remote terminal, build/test command APIs, and preview remain disabled.

### Latest Windows/WSL readiness checks

- Registry still reports `Windows 10 Pro`, `Professional`, build `26300.10251`; the build number and ProductName are not enough to confirm current supported branding. Microsoft documents WSL install support for Windows 10 2004/build 19041+ or Windows 11. This registry build is numerically newer, but the marketed OS release was not independently verified.
- `wsl.exe --status` and `wsl.exe --list --verbose` report that WSL is not installed. No distro is present.
- Read-only `Get-WindowsOptionalFeature -Online` checks for `Microsoft-Windows-Subsystem-Linux`, `VirtualMachinePlatform`, and `HypervisorPlatform` each require elevation in this context. CIM processor and computer-system virtualization queries returned Access Denied. Firmware virtualization, SLAT, and feature state therefore remain unconfirmed.
- **WSL go/no-go: not ready.** An administrator must review/approve installation, restart if requested, and verify firmware virtualization and WSL2 distro status before Linux verification can begin.

### Implemented worker foundation

- `src/execution/workerProtocol.ts`: versioned, request-ID-bound, bounded JSONL frames and strict isolation capability verification.
- `src/execution/WslBubblewrapSandbox.ts`: WSL process transport, Windows-project-root-to-WSL-path containment, streaming, redaction, output bounds, timeout propagation and cancellation through the existing process-tree killer. It remains unverified against a real distro.
- `worker/linux/aic_worker.py`: Linux worker that accepts one request, validates the protocol and exact `npm`/`pnpm`/`yarn` test/build allowlist, and uses bubblewrap. It requests a new user/PID/IPC/UTS/network namespace, disables nested user namespaces, drops capabilities, mounts root read-only, mounts only the registered project writable, remounts `.git` read-only, masks `.git/config`, worktree config/hooks, common credential files and credential directories, hides `/mnt`, `/home`, `/run` and `/tmp`, and exposes no provider credentials. It uses bounded output, a wall-clock timeout, process-group kill, CPU time, process-count, open-file, core-file and per-file-size limits.
- `worker/linux/test_aic_worker.py`: Linux-side tests for root containment, traversal, symlink escape, secret path masks, Git metadata masks, and exact command allowlisting. These could not be run on this Windows host. The Python executable was inaccessible, so Python syntax and Linux behavior are unverified.
- `src/execution/ApprovedCommandBroker.ts`: existing approval-bound command gate now has a single-heavy-task admission implementation in `src/execution/SingleHeavyTaskAdmission.ts`. It checks exact executable/argument allowlists, demands persistent approval before launch, takes the shared project write lock, passes cancellation and timeout into the OS adapter, and fails closed if absent/unhealthy.
- The command allowlist excludes Git and development-server commands. Sensitive Git operations stay in the existing separately approved Git service. Project worker mounts mask Git config/credentials and hooks. An arbitrary project build script can still mutate its own project files; it has no network or external project mounts under the worker policy.
- No AI provider runner was moved into WSL or wired to this worker. Current Claude/Codex runner remains the existing read-only, no-tools path. Worker provider execution is explicitly reported disabled. WSL login profiles/credentials and permission semantics require separate implementation and actual validation; do not forward Windows provider credentials into the worker.

### Focused verification

- `node node_modules/typescript/bin/tsc --noEmit`: passed.
- `npx vitest run src/execution/__tests__/ApprovedCommandBroker.test.ts src/execution/__tests__/workerProtocol.test.ts`: passed, 2 files / 11 tests. Covers broker fail-closed without a verified sandbox, exact command and project checks, approval binding, denied/cancelled requests, one-heavy-task admission, worker frame bounds, capability fail-closed, path mapping, and output redaction. The WSL transport uses an injected fixture in tests; no WSL process was required.
- `git diff --check`: passed after the plan update.
- No full test suite was run. Bubblewrap isolation, Linux symlink behavior on the Windows-backed project mount, Linux process cleanup, actual streaming/cancellation, CPU/process limits, and live WSL command execution remain unverified until Ubuntu exists.

### Manual post-install Ubuntu setup (not executed)

Run the first command in **Administrator PowerShell**. It enables WSL/Virtual Machine Platform and installs Ubuntu; restart Windows when requested. This is intentionally left for owner execution.

```powershell
wsl.exe --install --distribution Ubuntu
```

After first-run Ubuntu account creation, open Ubuntu and run:

```bash
sudo apt-get update
sudo apt-get install -y python3 bubblewrap
python3 --version
bwrap --version
```

Install the worker and configure the only allowed host project root. These commands assume the current checkout at `C:\Projects\ai-controller`, which appears in Ubuntu as `/mnt/c/Projects/ai-controller`:

```bash
sudo install -D -m 0755 /mnt/c/Projects/ai-controller/worker/linux/aic_worker.py /opt/aic/aic_worker.py
printf '{"projectsRoot":"/mnt/c/Projects"}\n' | sudo tee /etc/aic-worker.json >/dev/null
sudo chmod 0644 /etc/aic-worker.json
```

Run the prepared Linux security regression tests:

```bash
python3 -m unittest discover -s /mnt/c/Projects/ai-controller/worker/linux -p 'test_*.py' -v
```

Run the actual bubblewrap capability probe from Ubuntu. A valid response must say `isolationProbe=passed`, `networkIsolation=true`, `processRestrictions=true`, `projectWritable=true`, `gitReadOnly=true`, and `credentialsHidden=true`:

```bash
printf '%s\n' '{"version":1,"requestId":"00000000-0000-4000-8000-000000000001","operation":"capabilities"}' | python3 -I /opt/aic/aic_worker.py
```

Only after these pass, provision the exact project toolchain inside Ubuntu (the current backend project needs a supported Node 22 toolchain for its npm scripts), then run a disposable-project command request and verify timeout/cancel and no surviving process. The current host adapter is not yet wired into the API composition root or a mobile command endpoint, so this worker probe does not make remote builds available by itself. Provider CLIs must be installed and authenticated inside a separately designed worker profile using each provider's official flow; no subscription or account switching bypass is permitted.

Check WSL after administrator setup:

```powershell
wsl.exe --status
wsl.exe --list --verbose
```

The Ubuntu distro must report version `2`. Verify CPU virtualization from an elevated Windows diagnostic or firmware setup before proceeding. Recommended WSL resource cap remains 4 processors, 5 GiB memory, and 2 GiB swap. This is reversible user-level configuration; write only after approval, then shut WSL down to apply it:

```powershell
@"
[wsl2]
memory=5GB
processors=4
swap=2GB
"@ | Set-Content -LiteralPath "$env:USERPROFILE\.wslconfig" -Encoding ascii
wsl.exe --shutdown
```

### Remaining security gaps and AI editing gate

- The worker has not run under Linux. WSL and bubblewrap may fail on this host's firmware/kernel/policy; failure must leave the app disabled.
- WSL worker transport is not wired to the service composition root or API. Project commands cannot currently be requested remotely through the app.
- Claude/Codex WSL runners, provider auth separation, official permission-mode behavior, remote output/event bridging, and application-level approval integration for AI tool calls are not implemented. AI edit remains off.
- `RLIMIT_AS`/aggregate memory cgroups are not set. WSL's overall `.wslconfig` cap and one-heavy-task admission reduce pressure, but do not prove per-task memory isolation. Add and verify cgroup/systemd resource ceilings before untrusted builds or AI writes are enabled.
- Secret filename masks do not detect secrets embedded in ordinary source files. The worker does not expose home, Windows mounts, common credential paths, or Git remotes, but project content must still be treated as available to the model/build command.
- Current Linux worker commands have no network. This is deliberate. Any future provider network path must use a separate narrowly allowlisted proxy or isolated provider process, and must not provide general project command network access.

**AI edit go/no-go:** keep `aiEdit`, command execution and build/test APIs disabled until all are true: WSL2 and Ubuntu are confirmed; the worker capability probe passes on this host; negative tests prove no access to Windows/user credentials, outside projects, Git metadata writes, network, or nested namespaces; Linux worker unit tests pass; CPU, memory, process, output, timeout and cancellation limits are verified; provider CLIs run only inside their isolated worker and fail closed on sandbox failure; command approvals bind exact project/executable/arguments; app API routes are wired through the persistent ApprovalBroker and shared project lock; and actual disposable-project smoke tests leave no processes behind. Terminal, preview, and provider-backed editing require additional separate gates.

**Phase 2.5A status:** worker protocol, Linux isolation implementation, command policy, approval gate and focused host-side tests are prepared. WSL readiness is not confirmed; Linux worker behavior and provider integration are unverified. No capability is enabled; no Phase 3 work started.
