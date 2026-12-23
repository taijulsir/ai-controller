import type { ArtifactDeletionResult, ArtifactList, ArtifactMetadata } from "../artifacts";
import type { ExecutionResult } from "../controller/types";
import type { RepositoryInsightReport } from "../decisions/types";
import type { CurrentTaskReport, TaskCancellationOutcome } from "../executionstate/types";
import type {
  CommitDetail,
  CommitDiffStatResult,
  DiscardOutcome,
  DiscardPlan,
  GitHistoryResult,
  RepositoryHealthReport,
  WorkingTreeChangeDiff,
  WorkingTreeChangesResult,
} from "../git/types";
import type { ConflictResolutionOutcome } from "../gitengines/types";
import type { ApprovalGateRequest } from "../gitorchestration/types";
export type { IApprovalGateDelivery } from "../approval/interfaces";
import type { RepositorySnapshot } from "../intelligence/types";
import type { FailureClearResult, ProjectMemoryEvent, TaskFailureStatus } from "../memory/types";
import type { PipelineResult } from "../pipeline/types";
import type { RepositoryRecommendationReport } from "../recommendations/types";
import type { RecoveryOutcome } from "../recovery/types";
import type { RuntimeReport } from "../reporting/types";
import type { SessionReport, SessionStopOutcome } from "../session/types";
import type { UndoOutcome } from "../undo/types";
import type { BotCommand, OutgoingDocument, OutgoingMessage, ParsedCommand, TelegramCallbackQuery, TelegramUpdate } from "./types";

export interface ITelegramAdapter {
  handleUpdate(update: TelegramUpdate): Promise<void>;
}

export interface ITelegramClient {
  sendMessage(message: OutgoingMessage): Promise<void>;
  // Artifact Management: the one place a reply carries a real file rather
  // than text -- "/artifact get <id>" sends the artifact's own content this
  // way instead of inlining it into a message body.
  sendDocument(document: OutgoingDocument): Promise<void>;
  getUpdates(offset?: number, timeoutSeconds?: number, signal?: AbortSignal): Promise<TelegramUpdate[]>;
  answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void>;
  // Registers the bot's own command list (Bot API's setMyCommands) so
  // Telegram shows suggestions when the user types "/" -- see
  // TelegramCommands.ts for the actual list.
  setMyCommands(commands: readonly BotCommand[]): Promise<void>;
  sendApprovalMessage?(message: OutgoingMessage): Promise<number | undefined>;
  clearInlineKeyboard?(chatId: number, messageId: number): Promise<void>;
}

export interface ITelegramTransport {
  start(): Promise<void>;
  stop(): void;
}

export interface ITelegramCallbackHandler {
  handleCallback(callbackQuery: TelegramCallbackQuery): Promise<void>;
}

// Narrow, summary/detail-based sibling of IApprovalProvider.requestApproval()
// -- for callers (Recovery Planner steps, Conflict Resolution guided mode,
// Command Orchestrator, the divergence "ask" path) that have a correlationId
// and operator-facing text but no full Task object to build a prompt from.
// Backed by the exact same pending-map/settle()/timeout machinery
// TelegramApprovalProvider already uses for IApprovalProvider -- a second
// entry point into that one mechanism, not a second mechanism.
export interface ICommandParser {
  parse(text: string): ParsedCommand;
}

export interface IResponseFormatter {
  format(result: ExecutionResult): string;
  formatRepositoryStatus(snapshot: RepositorySnapshot): string;
  // Renamed from formatHistory: reachable only via "/task history" now --
  // see IApplicationService.getTaskExecutionHistory()'s own doc comment.
  formatTaskHistory(events: ProjectMemoryEvent[]): string;
  formatInsights(report: RepositoryInsightReport): string;
  // Repository Failure Policy redesign: /failures, /clear-failures.
  formatFailureStatus(states: TaskFailureStatus[]): string;
  formatClearFailuresResult(result: FailureClearResult): string;
  // Phase E: report is exactly what ApplicationService.getSessionStatus()
  // composed -- repository name, ClaudeSessionInfo, derived lifecycleState,
  // and the current task, all already decided upstream.
  formatSessionStatus(report: SessionReport): string;
  // Phase E: repositoryName is exactly what ApplicationService.resetSession()
  // returned -- always a plain confirmation, since resetSession() cannot
  // fail in a user-visible way.
  formatSessionResetResult(repositoryName: string): string;
  // Phase E: outcome is exactly what ApplicationService.stopSession()
  // composed -- every branch of the underlying cancellation (or lack of one)
  // is laid out here, never decided here.
  formatSessionStopResult(outcome: SessionStopOutcome): string;
  // Static command reference text — no input data, unlike every other
  // format* method above. Still lives here, not in TelegramAdapter, so
  // ResponseFormatter stays the single place Telegram-facing text is built.
  formatHelp(): string;
  formatRecommendations(report: RepositoryRecommendationReport): string;
  // Same RepositorySnapshot getRepositoryStatus() already returns for
  // /status — a narrower view over branch/workingTree only.
  formatBranch(snapshot: RepositorySnapshot): string;
  // Same RepositorySnapshot again — a view over branch.current/branches.
  formatBranches(snapshot: RepositorySnapshot): string;
  // Phase A (Task Management): report is exactly what
  // ApplicationService.getCurrentTask() returned -- undefined means no
  // execution is currently tracked for the resolved repository ("Idle"),
  // never a fabricated snapshot standing in for a real one.
  formatCurrentTask(report: CurrentTaskReport | undefined): string;
  // Phase A.2: outcome is exactly what ApplicationService.cancelCurrentTask()
  // returned -- every branch (nothing running, already finished, cancelled,
  // cancelled a pending approval, not cancellable, already cancelling) is
  // laid out here, never decided here.
  formatCancelResult(outcome: TaskCancellationOutcome): string;
  // Phase B: outcome is exactly what ApplicationService.undoLastExecution()
  // returned -- every branch (nothing to undo, execution in progress, drift
  // detected, undone) is laid out here, never decided here.
  formatUndoResult(outcome: UndoOutcome): string;
  // Git Orchestration redesign: /health, /recover, /resume, /abort --
  // each is exactly what the matching ApplicationService method returned,
  // laid out as text; none of them decide anything ApplicationService
  // hasn't already decided.
  // Git History & Inspection System: /history, /show, /diff -- each is
  // exactly what the matching ApplicationService method returned, laid out
  // as text; none of them decide anything ApplicationService hasn't already
  // decided.
  formatGitHistory(result: GitHistoryResult): string;
  formatCommitDetail(detail: CommitDetail): string;
  formatCommitDiff(result: CommitDiffStatResult): string;
  formatRepositoryHealth(report: RepositoryHealthReport): string;
  formatRecoveryResult(outcome: RecoveryOutcome | { kind: "nothing-to-recover" }): string;
  formatResumeResult(outcome: ConflictResolutionOutcome | { kind: "nothing-to-resume" }): string;
  formatAbortResult(outcome: { kind: "aborted"; operation: string } | { kind: "nothing-to-abort" }): string;
  // Working Tree Management: /changes, /showchanges, /discard <index>,
  // /discard all -- each is exactly what the matching ApplicationService
  // method returned, laid out as text; none of them decide anything
  // ApplicationService/WorkingTreeService hasn't already decided.
  formatWorkingTreeChanges(result: WorkingTreeChangesResult): string;
  formatWorkingTreeChangeDiff(result: WorkingTreeChangeDiff): string;
  formatDiscardResult(result: DiscardPlan | DiscardOutcome): string;
  formatPipelineResult(result: PipelineResult): string;
  // Phase 12: result is exactly what AutonomousExecutionOrchestrator.attemptExecution()
  // returned -- undefined means nothing eligible was found, never a
  // fabricated report standing in for a real attempt.
  formatAutonomousExecutionResult(result: PipelineResult | undefined): string;
  // Phase 8.10: all five consume the same RuntimeReport shape and only
  // select/join its already-produced title/health/summary/section content —
  // none of them reformat a value, reinterpret a finding, or parse a
  // severity string. RuntimeReportingEngine remains the only place that
  // content is produced.
  formatRuntimeReport(report: RuntimeReport): string;
  formatRuntimeStatus(report: RuntimeReport): string;
  formatRuntimeDiagnostics(report: RuntimeReport): string;
  formatRuntimeMonitoring(report: RuntimeReport): string;
  formatRuntimePolicy(report: RuntimeReport): string;
  // Phase C.1: the one place an unexpected (non-CommandParser) error becomes
  // a reply -- removes what used to be the same "Something went wrong: ..."
  // string built inline, three separate times, inside TelegramAdapter.
  formatUnexpectedError(error: unknown): string;
  // Phase C.1: the one place a CommandParser rejection becomes a reply --
  // previously sent to the user as TelegramAdapter's raw error.message, with
  // no consistent styling.
  formatCommandError(message: string): string;
  // Phase C.1: a static literal, moved out of TelegramAdapter so no reply it
  // sends is ever built inline.
  formatUnauthorized(): string;

  // Artifact Management: list/searchArtifacts already return an ArtifactList
  // (summaries only) -- these two render it exactly as returned, never
  // re-sorting or re-filtering.
  formatArtifactList(list: ArtifactList): string;
  formatArtifactSearchResults(query: string, list: ArtifactList): string;
  formatArtifactNotFound(id: string): string;
  // The caption attached to the sendDocument reply "/artifact get <id>"
  // produces -- distinct from every other format* method here, since this
  // one never becomes a standalone sendMessage text.
  formatArtifactCaption(metadata: ArtifactMetadata): string;
  // Covers both "/artifact delete <id>" and "/artifact delete <id1> <id2>
  // ..." -- single deletion is just the one-id case of the same result
  // shape, never a separate format* method.
  formatArtifactDeleteResult(result: ArtifactDeletionResult): string;
  // total is the current artifact count, fetched fresh so the prompt always
  // reflects reality even if artifacts were created/deleted since the last
  // one -- rendered only when confirmed=false reached this far (i.e. the
  // user sent a bare "/artifact delete-all").
  formatArtifactDeleteAllConfirmation(total: number): string;
  formatArtifactDeleteAllResult(result: { totalDeleted: number; totalRemaining: number; elapsedMs: number }): string;
  formatArtifactIndexRebuildResult(result: { before: number; after: number; elapsedMs: number }): string;
}

export interface ITelegramSecurity {
  isAuthorized(userId: number): boolean;
  // Distinct from isAuthorized: gates the destructive/maintenance
  // "/artifact delete" and "/artifact rebuild-index" subcommands to the
  // single configured admin user, on top of (not instead of) the general
  // allowed_users check.
  isAdmin(userId: number): boolean;
}
