import type {
	Agent as RuntimeAgent,
	AgentMessage,
	CheckpointStore,
	ExecutionOptions,
	JSONObject,
	ModelConfig,
	ObservationLogObserverMemory,
	ResumeOptions,
	RunOptions,
	SerializableAgentState,
	SideCallUsageReport,
	TokenUsage,
	Workspace,
} from '@n8n/agents';
import type { ModelCallContext } from '@n8n/ai-utilities/model-usage';
import type { AgentToolOutputFile, AgentToolSkippedFile, StoredAgentConfig } from '@n8n/api-types';
import type { User } from '@n8n/db';
import type { IBinaryData } from 'n8n-workflow';

import type { ImportedSandboxFile } from '../agent-sandbox-files.service';
import type { AgentTurnRequest } from '../agent-turn-execution.service';
import type { CancelBackgroundJobOutcome } from '../background/agent-background-job.service';
import type { SubAgentJobReceipt } from '../background/sub-agent-background-runner';
import type {
	CloudBrowserCredentialPolicy,
	CloudBrowserAllowedCredentials,
	CloudBrowserRequestAttribution,
	CloudBrowserSiteApprovalPolicy,
} from '../cloud-browser/cloud-browser-session-provider';
import type {
	CloudBrowserJobState,
	CloudBrowserLoginSaveResult,
	CloudBrowserSessionEvent,
} from '../cloud-browser/cloud-browser-session-manager';
import type { AgentBackgroundJob } from '../entities/agent-background-job.entity';
import type { AgentExecutionThread } from '../entities/agent-execution-thread.entity';
import type { ToolRegistry } from '../tool-registry';
import type { StoredAttachmentRef } from '../types/agent-chat-attachment';
import type { AgentCompletingBoundaryHook } from '../types/agent-host-instruction';
import type { AgentExecutionStreamChunk } from '../types/agent-steering';
import type {
	AgentTurnFinalizeOutcome,
	AgentTurnStatus,
	FormattedTurnError,
} from '../types/agent-turn-outcome';
import type {
	SystemAgentHostEventEmitter,
	SystemAgentTransientHostEventEmitter,
} from './system-agent-host-events';

export type { AgentHostInstruction as SystemAgentHostInstruction } from '../types/agent-host-instruction';

/** The thread of a system-agent turn, as the provider hooks receive it. */
export type { AgentExecutionThread as SystemAgentThread } from '../entities/agent-execution-thread.entity';

/** Who pays for a cloud browser session. See `cloudBrowserSessionAttribution`. */
export type { CloudBrowserRequestAttribution as SystemAgentCloudBrowserAttribution } from '../cloud-browser/cloud-browser-session-provider';

/** How the cloud browser handles site approval. See `cloudBrowserSiteApprovalPolicy`. */
export type { CloudBrowserSiteApprovalPolicy as SystemAgentCloudBrowserSiteApprovalPolicy } from '../cloud-browser/cloud-browser-session-provider';

/** How the cloud browser handles credential creation. See `cloudBrowserCredentialPolicy`. */
export type { CloudBrowserCredentialPolicy as SystemAgentCloudBrowserCredentialPolicy } from '../cloud-browser/cloud-browser-session-provider';

/** The credentials that a cloud browser run can create. See `SystemAgentBackgroundJobRequest`. */
export type { CloudBrowserAllowedCredentials as SystemAgentCloudBrowserAllowedCredentials } from '../cloud-browser/cloud-browser-session-provider';

/** The stream chunks that a system-agent provider sees through `onChunk`. */
export type { AgentExecutionStreamChunk, SteeredMessageEvent } from '../types/agent-steering';

/** Provider-defined, JSON-safe turn options. The queue stores them with the message. */
export type SystemAgentTurnOptions = Record<string, unknown>;

/** The "always allow" decisions that the user made in one thread of a system agent. */
export interface SystemAgentSessionGrants {
	load(): Promise<Set<string>>;
	grant(key: string): Promise<void>;
	revoke(key: string): Promise<void>;
}

interface SystemAgentTurnBase<TLease> {
	user: User;
	thread: AgentExecutionThread;
	resourceId: string;
	/** Aborts when the turn stops: a user cancel, the queue, or `runOptions.abortSignal`. */
	abortSignal: AbortSignal;
	/** The lease from the provider's workspace source. It is not set when the provider has no source. */
	workspace?: TLease;
	/**
	 * The memory of the agent in the Agents tables. Give it to the agent the
	 * provider builds, so the turn's messages, title and observations are stored
	 * with the thread.
	 */
	memory: ObservationLogObserverMemory;
	/**
	 * The checkpoint store of the agent. Give it to the agent the provider
	 * builds: the runtime resumes a suspended turn only from this store.
	 */
	checkpointStore: CheckpointStore;
	/** The "always allow" decisions in the thread. They last until the thread is deleted. */
	sessionGrants: SystemAgentSessionGrants;
	/**
	 * Send a custom event to the chat during this turn. The runtime streams it
	 * as a `host-event` SSE event and records it with the turn, so history
	 * shows it again after a reload. Pass a `key` to update an earlier event
	 * with the same name. The provider can keep the callback for its tools
	 * and hooks. `onSettled` can emit only when the turn has an execution
	 * record. Events after `onSettled` returns are dropped. It throws when
	 * the payload is larger than 64 KiB as JSON. The stream and history return
	 * the payload as it is, so do not put secrets in it.
	 */
	emitHostEvent: SystemAgentHostEventEmitter;
	/**
	 * Send a custom event that the chat shows live, such as a preview. The
	 * runtime streams it as a `transient-host-event` SSE event and does not
	 * record it, so history does not show it after a reload. Events after the
	 * turn closed are dropped. It throws when the payload is larger than 1 MiB
	 * as JSON. Do not put secrets in it.
	 */
	emitTransientHostEvent: SystemAgentTransientHostEventEmitter;
	/**
	 * Find a file that the user attached to any message of this thread, by id.
	 * Gives `undefined` for a file of another thread.
	 */
	readFile(fileId: string): Promise<SystemAgentFile | undefined>;
	/**
	 * The binary data entry of a file of this thread, for the input of a
	 * workflow run. It points to the stored bytes, so nothing is copied. Gives
	 * `undefined` for a file of another thread, or when storage no longer has
	 * the bytes.
	 */
	readFileBinary(fileId: string): Promise<IBinaryData | undefined>;
	/**
	 * Store a binary that a workflow run returned as a file of this thread, in
	 * the system chat of the user, the same as the workflow tools of project
	 * agents. `passedOn` marks a file of this thread that the run passed on
	 * unchanged. Gives a skipped file with the reason for a file over a cap, a
	 * file that storage could not take, or a binary that the run's workflow does
	 * not own and was not granted. With `passedOnOnly`, it only looks up a file
	 * of this thread that the run passed on unchanged and never stores a new
	 * file: it gives `undefined` for any other binary.
	 */
	storeWorkflowFile(
		binary: IBinaryData,
		source: SystemAgentWorkflowFileSource,
		options?: { passedOnOnly?: boolean },
	): Promise<SystemAgentStoredWorkflowFile | SystemAgentSkippedFile | undefined>;
	/**
	 * The sandbox files of project agents, for this turn. It is set only when
	 * `usesSandboxFiles` of the provider gives `true`.
	 */
	sandboxFiles?: SystemAgentSandboxFiles;
	/**
	 * Whether this turn can run a cloud browser: the provider has the hook
	 * {@link SystemAgentProvider.isCloudBrowserEnabled} and this instance
	 * supports the cloud browser. The hook then decides if it is on.
	 */
	cloudBrowserSupported: boolean;
	/**
	 * Starts a background job that runs a sub-agent of this agent. The
	 * sub-agent must be one of the `subAgents` of the provider. The job
	 * continues after the turn ends.
	 */
	startBackgroundJob(request: SystemAgentBackgroundJobRequest): Promise<SubAgentJobReceipt>;
	/**
	 * The background jobs of the thread that have not ended: running, waiting for the user, or paused.
	 * Empty when the jobs cannot be read.
	 */
	listRunningBackgroundJobs(): Promise<SystemAgentRunningBackgroundJob[]>;
	/**
	 * Cancels a background job of this thread. Gives `not-found` for a job of another thread. The
	 * agent gets the outcome here, so the ended job does not wake it. When the job is cancelled,
	 * this also waits for the release of its cloud browser.
	 */
	cancelBackgroundJob(jobId: string): Promise<SystemAgentBackgroundJobCancellation>;
}

/** What a cancel of a background job did. */
export interface SystemAgentBackgroundJobCancellation {
	outcome: CancelBackgroundJobOutcome;
	jobThreadId?: string;
}

/** A background job of the thread that has not ended. */
export interface SystemAgentRunningBackgroundJob {
	id: string;
	title: string;
	/** Set while the job has an open cloud browser, or waits for the approval to open one. */
	cloudBrowserState?: CloudBrowserJobState;
}

/** The sandbox files feature of project agents, as a system-agent turn uses it. */
export interface SystemAgentSandboxFiles {
	/** The largest import into the sandbox, in bytes (`N8N_AGENTS_FILES_MAX_IMPORT_MB`). */
	maxImportBytes: number;
	/**
	 * Copy files of the thread into `inputs/` of the workspace, as `import_files`
	 * of project agents does. Each key is a path relative to `inputs/`, each
	 * value a fileId. Nothing is written when a check fails.
	 * @throws {UserError} with a message for the model, when a file is not in
	 * the thread, a path leaves `inputs/`, the files are over the import cap, or
	 * the copy fails. The message of a failed copy names the files that were
	 * copied before it.
	 */
	importFiles(
		workspace: Workspace,
		files: Record<string, string>,
		abortSignal?: AbortSignal,
	): Promise<ImportedSandboxFile[]>;
	/**
	 * Store a file of `outputs/` of the workspace as a file of the thread, in
	 * the system chat of the user. The chat and `readFile` can then find it.
	 * @throws {UserError} with a message for the model, when the file is not
	 * in `outputs/`, is too large or cannot be read.
	 */
	storeOutput(
		workspace: Workspace,
		path: string,
		abortSignal?: AbortSignal,
	): Promise<SystemAgentStoredFile>;
	/**
	 * The files of this thread, newest first: uploads of every turn and files
	 * from the sandbox. `readFile` finds each listed file.
	 */
	listFiles(): Promise<SystemAgentListedFile[]>;
}

/** A file that a system-agent turn stored in its thread. */
export type SystemAgentStoredFile = AgentToolOutputFile;

/** A file that a workflow run returned. `passedOn` marks a file of the thread that the run passed on unchanged. */
export type SystemAgentStoredWorkflowFile = SystemAgentStoredFile & { passedOn?: true };

/** A file that a system-agent turn did not store, with the reason. */
export type SystemAgentSkippedFile = AgentToolSkippedFile;

/** The workflow run that returned a binary. */
export interface SystemAgentWorkflowFileSource {
	workflowId: string;
	/** The stored binaries that the run had read access to without an owner check. */
	grantedBinaryIds?: string[];
}

/** A file of a system-agent thread, as `listFiles` gives it. */
export interface SystemAgentListedFile extends SystemAgentStoredFile {
	/**
	 * `upload` for a file that the user attached, `sandbox` for a file that the
	 * agent stored from its sandbox, `workflow` for a file that a workflow run returned.
	 */
	origin: 'upload' | 'sandbox' | 'workflow';
	/** ISO 8601 time when the file was stored. */
	createdAt: string;
}

/** A stored file of a system-agent thread. */
export interface SystemAgentFile {
	fileName: string;
	mimeType: string;
	sizeBytes: number;
	/** Checks that storage still has the bytes, without loading them. */
	hasContent(): Promise<boolean>;
	/** Loads the bytes. Gives `undefined` when storage no longer has them. */
	readContent(): Promise<Buffer | undefined>;
}

export interface SystemAgentStartTurn<TLease = unknown> extends SystemAgentTurnBase<TLease> {
	type: 'start';
	/** Execution id when the queue admitted the turn. */
	executionId?: string;
	/** The message as the user wrote it. It is the stored transcript text. */
	message: string;
	attachments: StoredAttachmentRef[];
	/**
	 * The content of one attachment of this turn. Gives `undefined` for a file
	 * that is not an attachment of this turn or no longer exists.
	 */
	readAttachment(ref: StoredAttachmentRef): Promise<Buffer | undefined>;
	options: SystemAgentTurnOptions;
}

export interface SystemAgentResumeTurn<TLease = unknown>
	extends SystemAgentTurnBase<TLease>,
		Pick<ResumeOptions, 'runId' | 'toolCallId'> {
	type: 'resume';
	/** Host metadata the suspended run stored in its checkpoint. */
	checkpointHostMetadata: JSONObject;
	/**
	 * The tool calls that the checkpoint holds open, the resumed one included.
	 * The runtime can send them again as suspensions during the resume.
	 */
	openSuspensions: Array<Pick<SuspendedToolCall, 'toolCallId' | 'toolName' | 'suspendPayload'>>;
	resumeData: unknown;
}

/** A tool call that a suspended run still waits on. */
export type SuspendedToolCall = Extract<
	SerializableAgentState['pendingToolCalls'][string],
	{ suspended: true }
>;

export type SystemAgentTurn<TLease = unknown> =
	| SystemAgentStartTurn<TLease>
	| SystemAgentResumeTurn<TLease>;

/**
 * The outcome that the runtime stores for the turn. A turn that failed
 * before it had an execution record has no `executionId`.
 */
export type SystemAgentTurnOutcome = Omit<AgentTurnFinalizeOutcome, 'executionId'> & {
	executionId?: string;
};

/** A built runtime for one turn, plus the hooks the host calls while the turn runs. */
export interface SystemAgentTurnHandle {
	agent: RuntimeAgent;
	toolRegistry?: ToolRegistry;
	/** Model input for a start turn. Defaults to the stored message. */
	input?: Extract<AgentTurnRequest, { type: 'start' }>['input'];
	/** Stored on the checkpoint. A resume receives it back. */
	hostMetadata?: JSONObject;
	/**
	 * Extra SDK run options, such as telemetry. `abortSignal` stops the turn at
	 * any time. The host sets `persistence`, so a provider cannot change it.
	 * Use `onSideCallUsage` on the handle, not here.
	 */
	runOptions?: Omit<
		Partial<RunOptions & ExecutionOptions> & Partial<ResumeOptions>,
		'persistence' | 'onSideCallUsage'
	>;
	onChunk?: (chunk: AgentExecutionStreamChunk) => void;
	/**
	 * Called once when the runtime admits the turn and records its execution,
	 * before the model runs. A turn that the runtime rejects, for example a
	 * second answer to the same card, never calls it. A failing hook only logs
	 * a warning.
	 */
	onExecutionStarted?: (executionId: string) => void;
	/**
	 * Runs the turn inside a context of the provider, such as the active span
	 * of its trace. The runtime calls it once and runs the whole turn in `run`,
	 * so model calls, tools and the settle hook see the same context. It must
	 * call `run` exactly once and return or throw its result.
	 */
	withTurnContext?: <T>(run: () => Promise<T>) => Promise<T>;
	/**
	 * The workflow execution that the turn works on, for its model calls. The runtime adds it to
	 * the scope of the turn, which `withTurnContext` cannot reach: the runtime opens that scope
	 * inside it.
	 */
	modelCallContext?: Required<Pick<ModelCallContext, 'workflowId' | 'executionId'>>;
	/**
	 * Called when the agent tries to end the turn and the turn can continue.
	 * Return an instruction to give the model one more step in the same turn,
	 * for example to finish a step that the agent skipped. Input that the user
	 * steered into the turn goes first; the hook runs again at the next stop.
	 *
	 * The runtime adds at most one instruction for each turn. The provider
	 * must still make sure that a later turn does not add the same instruction
	 * again, for example with a stored marker. A failing hook only logs a
	 * warning, and the turn ends.
	 */
	onCompletingBoundary?: AgentCompletingBoundaryHook;
	/**
	 * Called once for each model call that runs beside the turn: title
	 * generation, the observation-log observer and reflector, and episodic
	 * memory. The report has the model, the token usage, the cost and a
	 * `reportId` that is stable for the call, so a provider can bill it once.
	 * `cost` is absent when the catalog is unavailable or the model has no
	 * pricing, so bill from `usage`. The runtime sends no report for a call
	 * that returns no usage.
	 * The host still adds the cost to the execution. The runtime awaits the
	 * callback, so a slow callback delays title generation. A failing callback
	 * only logs a warning and does not stop the turn.
	 */
	onSideCallUsage?: (report: SideCallUsageReport) => void | Promise<void>;
	/**
	 * Called once per turn with its outcome, before the runtime stores the
	 * turn record. A turn without an execution record settles after it fails.
	 * When the turn has an execution record, host events that the hook emits
	 * reach the stream before `done` and are kept in history. Otherwise they
	 * are dropped. Do not read the stored execution here, because it is not
	 * final yet.
	 */
	onSettled?: (outcome: SystemAgentTurnOutcome) => Promise<void>;
	/**
	 * Give the user-facing form of a turn error: the text, and an optional
	 * client code such as `quota_exhausted`. The runtime awaits this once per
	 * error, before it sends the `error` event and stores the execution error,
	 * so it can do async work such as a credit check. Keep it short: the error
	 * event waits for it.
	 *
	 * The provider owns the text. The runtime sends the text and code to the
	 * client unchanged. It stores the text as the execution error, where the
	 * usual secret redaction of execution records applies. The code is not
	 * stored, so the history shows the text without it. Return `undefined`, or
	 * an empty message, to keep the raw error.
	 * When it throws, the runtime logs the failure and keeps the raw error.
	 * Errors that already have a client code, such as `turn_already_running`,
	 * are not formatted.
	 */
	formatError?: (error: unknown) => Promise<FormattedTurnError | undefined>;
}

/** The sandbox scope of one thread of a system agent. */
export interface SystemAgentWorkspaceScope {
	agentId: string;
	threadId: string;
	/** The working project of the thread. */
	projectId: string;
	user: User;
}

/** The scope of a deleted thread. A host that deletes threads on its own path may not know the user. */
export interface SystemAgentWorkspaceDestroyScope {
	agentId: string;
	threadId: string;
	userId?: string;
}

/** A thread of a system agent and the user who acted on it. */
export interface SystemAgentThreadScope {
	user: User;
	thread: AgentExecutionThread;
}

/** The thread that a user deletes, with the Agents memory that still holds its state. */
export interface SystemAgentThreadDeletionScope {
	agentId: string;
	threadId: string;
	/** The working project of the thread. */
	projectId: string;
	/** The user who deletes the thread. Account cleanup also deletes threads. */
	userId: string;
	memory: ObservationLogObserverMemory;
}

/** The thread of a turn that a user stopped. */
export interface SystemAgentUserStopScope {
	agentId: string;
	threadId: string;
	userId: string;
	/**
	 * The host metadata of the suspended run that the stop cancelled. Absent
	 * when a turn was running: that turn settles as cancelled.
	 */
	suspendedHostMetadata?: JSONObject;
}

/** Work that runs after the thread deletion commits. */
export type SystemAgentAfterThreadDeletion = () => Promise<void>;

/**
 * Supplies the sandbox workspace of a system agent. The provider keeps its own
 * sandbox identity, images and lifecycle. The runtime only reports when a turn
 * starts and settles, and when a thread is deleted. The lease is opaque to the
 * runtime: it passes the lease to `prepareTurn` and back to `release`.
 */
export interface SystemAgentWorkspaceSource<TLease = unknown> {
	/**
	 * Give the lease for one turn (start or resume). Return `undefined` when the
	 * turn has no workspace. Do not start a sandbox here. Start it on first use,
	 * so that a turn that does not use the sandbox stays cheap.
	 */
	acquire(scope: SystemAgentWorkspaceScope): Promise<TLease | undefined>;
	/**
	 * The turn settled. The source can drop cached handles. Keep this fast:
	 * the client gets the `done` event and the queue starts the next turn only
	 * after it returns. Start slow work, such as a sandbox stop, in the
	 * background. A failure is logged and does not change the turn result.
	 */
	release?(
		scope: SystemAgentWorkspaceScope,
		lease: TLease,
		outcome: SystemAgentTurnOutcome,
	): Promise<void>;
	/** The thread was deleted. Delete its sandbox. A failure is logged. */
	destroy?(scope: SystemAgentWorkspaceDestroyScope): Promise<void>;
}

/**
 * A code-defined, instance-level agent. The Agents runtime owns the queue,
 * steering, checkpoints, HITL resume and recording. The provider builds a
 * fresh runtime for each turn and adds its own access checks on top of the
 * runtime floor (see `canUseSystemAgent`).
 */
export interface SystemAgentProvider<TLease = unknown> {
	/** Only user-facing providers offer chat routes. Both kinds still check execution access. */
	readonly visibility: 'user' | 'internal';
	readonly agentId: string;
	readonly name: string;
	/**
	 * Sub-agents that this agent starts as background jobs, and the only ones it can start.
	 * Each is an instance agent: its row is made when its first job starts, and the runtime
	 * builds it from `config`.
	 */
	readonly subAgents?: ReadonlyArray<{ id: string; name: string; config: StoredAgentConfig }>;
	/** The sandbox workspace source. Without a source, the turns of the agent have no sandbox. */
	readonly workspace?: SystemAgentWorkspaceSource<TLease>;
	/**
	 * Agent-specific access checks for the user that do not depend on a project,
	 * such as a setting that turns the agent off. Every route that reads or
	 * continues a conversation runs them, and so does the thread list. Stop and
	 * delete do not, so that a user can always clean up their own threads.
	 */
	authorizeUser(user: User): Promise<boolean>;
	/**
	 * Agent-specific access checks for the user in the working project. The
	 * runtime calls this only after its floor check and `authorizeUser` passed.
	 */
	authorize(user: User, projectId: string): Promise<boolean>;
	/**
	 * Whether the OTel spans of the turns record inputs and outputs. The agent
	 * tracing record settings still apply. Without it, the spans record none:
	 * a system agent sees data from the whole instance. A provider that sets
	 * its own `telemetry` in the run options replaces these spans.
	 */
	recordsTraceContent?(): boolean;
	/**
	 * Whether the turns get the sandbox files of project agents: copy thread
	 * files into the sandbox, store its output files and list the thread files.
	 * The runtime asks before each turn, so a provider can read a feature flag.
	 * Without it, the turns get no sandbox files.
	 */
	usesSandboxFiles?(): Promise<boolean>;
	prepareTurn(turn: SystemAgentTurn<TLease>): Promise<SystemAgentTurnHandle>;
	/**
	 * The user-facing text and code of an error that `prepareTurn` threw. The
	 * turn has no handle yet, so its `formatError` cannot run. The same rules
	 * apply: return `undefined`, or an empty message, to keep the raw error.
	 * When it throws, the runtime logs the failure and keeps the raw error.
	 * The errors of a stopped turn and errors that already have a client code
	 * are not formatted.
	 */
	formatSetupError?(user: User, error: unknown): Promise<FormattedTurnError | undefined>;
	/** Turn options for a message sent through the system-agent chat route. */
	chatTurnOptions?(
		user: User,
		thread: AgentExecutionThread,
		clientContext?: Record<string, unknown>,
	): Promise<SystemAgentTurnOptions>;
	/** Convert a resume payload from a client into the tool's resume data. */
	normalizeResumeData?(resumeData: unknown): unknown;
	/**
	 * The resources that a stored user message sent, such as mentioned
	 * workflows. The chat history returns them as the `references` of the
	 * message. `modelInput` is the stored model input of the message, that is
	 * the `input` of the turn handle. Return an empty list when there are none.
	 */
	readMessageReferences?(modelInput: AgentMessage): unknown[];
	/**
	 * Called after a user starts a new thread of this agent, once the thread is
	 * stored. A failure is logged and does not change the result.
	 */
	onThreadCreated?(scope: SystemAgentThreadScope): void | Promise<void>;
	/**
	 * Called after a user deletes a thread of this agent through a chat route.
	 * Account cleanup does not call it. A failure is logged and does not change
	 * the result.
	 */
	onThreadDeleted?(scope: SystemAgentThreadScope): void | Promise<void>;
	/**
	 * Called before a user deletes a thread of this agent, while the thread
	 * state can still be read. Do not change data here: the deletion can still
	 * fail, for example while a turn runs. Return the cleanup that must run
	 * after the deletion commits. A failure is logged and does not stop the
	 * deletion.
	 */
	onBeforeThreadDeletion?(
		scope: SystemAgentThreadDeletionScope,
	): Promise<SystemAgentAfterThreadDeletion | undefined>;
	/**
	 * Called after a user stopped a turn of this agent through a chat route.
	 * The runtime calls it only when the stop took effect: a turn was running,
	 * or a suspended run was cancelled. A failure is logged and does not change
	 * the stop result.
	 */
	onUserStoppedTurn?(scope: SystemAgentUserStopScope): void | Promise<void>;
	/**
	 * Whether the cloud browser is enabled for `agentId`. `agentId` can be this
	 * agent or one of its sub-agents. Without this hook, or when it fails, the
	 * run gets no browser tools.
	 */
	isCloudBrowserEnabled?(agentId: string): boolean | Promise<boolean>;
	/**
	 * The site approval policy of the cloud browser of `agentId`. Read at each browser call.
	 * Without this hook, it is "require_approval".
	 */
	cloudBrowserSiteApprovalPolicy?(
		agentId: string,
	): CloudBrowserSiteApprovalPolicy | Promise<CloudBrowserSiteApprovalPolicy>;
	/**
	 * The credential creation policy of the cloud browser of `agentId`. Read at each
	 * credential the browser creates. Without this hook, the cloud browser of this agent and
	 * its sub-agents cannot capture secrets or create credentials.
	 */
	cloudBrowserCredentialPolicy?(
		agentId: string,
	): CloudBrowserCredentialPolicy | Promise<CloudBrowserCredentialPolicy>;
	/**
	 * Whether the user can save a cloud browser login for `domain`, a registrable domain such
	 * as "github.com", and use it in a later session of `agentId`. Called at each check, so a
	 * change applies to a running job. Without this hook, or when it fails, saved logins are off.
	 */
	canSaveCloudBrowserLogin?(agentId: string, domain: string): boolean | Promise<boolean>;
	/**
	 * What happened to the cloud browser logins of `threadId`, a thread of `agentId`, when its
	 * run ended: which were saved, left unsaved or removed. n8n reports it, not the agent, so the
	 * system agent can trust it. Called only when something happened, before the job of the
	 * thread is reported, and only in the process that ran the browser.
	 */
	onCloudBrowserLoginsSettled?(
		agentId: string,
		threadId: string,
		results: SystemAgentCloudBrowserLoginResult[],
	): void | Promise<void>;
	/** A cloud browser session of a background job started or ended. `threadId` is the thread that started the job. */
	onCloudBrowserSessionEvent?(
		job: { agentId: string; userId: string; threadId: string; jobId: string },
		event: SystemAgentCloudBrowserSessionEvent,
	): void;
	/**
	 * Who pays for a cloud browser session that `agentId` opens. `agentId` can be
	 * this agent or one of its sub-agents. Return `undefined` to bill the agent, as
	 * for a project agent. An error stops the session from opening.
	 */
	cloudBrowserSessionAttribution?(scope: {
		agentId: string;
		/** The thread of the run that opens the session. */
		threadId: string;
		/** The thread of the turn that delegated the run, when a turn delegated it. */
		parentThreadId?: string;
		/** The background job of the run. Only background runs have one. */
		backgroundJobId?: string;
	}): CloudBrowserRequestAttribution | undefined;
	/**
	 * Returns the model that a sub-agent of this agent runs on.
	 *
	 * The config of such a sub-agent has no model. The runtime calls this hook
	 * each time it builds the sub-agent: at the start of a run and after each
	 * pause. A sub-agent run fails when the provider does not have this hook.
	 */
	resolveSubAgentModel?(scope: {
		user: User;
		/** The thread of the turn that delegated the run. */
		threadId: string;
	}): Promise<SystemAgentSubAgentModel>;
	/**
	 * Called when the user answered a card of a background job of this agent,
	 * and the job runs on with the answer. `card` is what the job's tool asked.
	 * A failing hook only logs a warning.
	 */
	onBackgroundJobCardAnswered?(scope: {
		user: User;
		thread: AgentExecutionThread;
		card: { toolName: string; suspendPayload: unknown };
		resumeData: unknown;
	}): void;
	/**
	 * Returns the message that tells this agent that its background jobs
	 * ended. The runtime queues it as a hidden message on the thread, and the
	 * agent answers it in a normal turn.
	 *
	 * Return `undefined` to send no message. An error keeps the results, and
	 * the runtime calls the hook again later. An agent without this hook gets
	 * the message that project agents get.
	 */
	formatBackgroundJobsMessage?(scope: {
		user: User;
		thread: AgentExecutionThread;
		jobs: SystemAgentEndedBackgroundJob[];
	}): string | undefined | Promise<string | undefined>;
	/**
	 * Called when the runtime marks the results of these jobs as consumed: after
	 * it queued their message, or when it dropped them because the user can no
	 * longer use the thread. A failing hook only logs a warning.
	 */
	onBackgroundJobsConsumed?(scope: { jobs: SystemAgentEndedBackgroundJob[] }): void;
	/** Called once when a background job of this agent ends. `threadId` is the thread that started it. */
	onBackgroundJobEnded?(
		scope: { userId: string; threadId: string },
		job: SystemAgentEndedBackgroundJob,
	): void;
	/**
	 * Called once for each execution of a run that a turn of this agent
	 * delegated, foreground or background, after the runner tries to store
	 * the execution record. The report is sent even when storing fails, so the
	 * row can be missing or not final. `thread` is the thread of that turn. A
	 * failing callback only logs a warning. A report that is still in progress
	 * at shutdown is lost.
	 */
	onDelegatedRunUsage?(
		report: SystemAgentDelegatedRunUsageReport,
		scope: { thread: AgentExecutionThread },
	): void | Promise<void>;
	/**
	 * Called once for each side call of a run that a turn of this agent
	 * delegated: title generation, the observation-log observer and
	 * reflector, and episodic memory. A side call can finish after the run.
	 * `thread` is the thread of the delegating turn. A failing callback only
	 * logs a warning.
	 */
	onDelegatedSideCallUsage?(
		report: SystemAgentDelegatedSideCallUsageReport,
		scope: { thread: AgentExecutionThread },
	): void | Promise<void>;
}

export interface SystemAgentBackgroundJobRequest {
	/** The id of the agent row of the sub-agent. */
	subAgentId: string;
	/** A short name for the job. The chat shows it. */
	title: string;
	goal: string;
	context?: string;
	/**
	 * The credentials that the cloud browser of the job can create, and their project. Needs
	 * `cloudBrowserCredentialPolicy`. Without it, the job creates none.
	 */
	cloudBrowserAllowedCredentials?: CloudBrowserAllowedCredentials;
}

/** What happened to one cloud browser login when its session ended. */
export type SystemAgentCloudBrowserLoginResult = CloudBrowserLoginSaveResult;

export type SystemAgentCloudBrowserSessionEvent = CloudBrowserSessionEvent;

export type SystemAgentCloudBrowserJobState = CloudBrowserJobState;

/** A background job that ended: it completed, failed, timed out or was cancelled. */
export type SystemAgentEndedBackgroundJob = Pick<
	AgentBackgroundJob,
	| 'id'
	| 'title'
	| 'status'
	| 'subAgentId'
	| 'childThreadId'
	| 'result'
	| 'error'
	| 'files'
	| 'skippedFiles'
	| 'createdAt'
	| 'settledAt'
>;

/** The model that the sub-agents of a system agent run on. */
export interface SystemAgentSubAgentModel {
	model: ModelConfig;
	/**
	 * The model as `provider/model-name`. The runtime reads capabilities from
	 * it, such as prompt caching and the file types that the model accepts.
	 */
	modelId: string;
}

/** The usage of one execution of a delegated run. */
export interface SystemAgentDelegatedRunUsageReport {
	/** The execution of the delegated run. Stable, so a provider can bill it once. */
	executionId: string;
	/** The child thread of the delegated run. */
	threadId: string;
	/** The background job of the delegated run. Only background runs have one. */
	backgroundJobId?: string;
	/** The execution of the turn that delegated the run. */
	parentExecutionId: string;
	/**
	 * The outcome of the execution, not of the task. A budget stop and a
	 * paused run are `completed`, as for a top-level turn. A max-iterations
	 * stop and a `mark_session_failed` call are also `completed` here, but the
	 * stored row has status `error`.
	 */
	status: AgentTurnStatus;
	model: string | null;
	/**
	 * The usage from the run's `finish` chunk: tokens, cache details, the
	 * prompt-size split and the cost. Side calls of the run are not included.
	 */
	usage: TokenUsage;
}

/**
 * The usage of one side call of a delegated run. `reportId` is stable for the
 * call, so a provider can bill it once. `cost` is absent when the model has no
 * pricing.
 */
export interface SystemAgentDelegatedSideCallUsageReport extends SideCallUsageReport {
	/** The execution of the delegated run that made the side call. */
	executionId: string;
	/** The child thread of the delegated run. */
	threadId: string;
	/** The background job of the delegated run. Only background runs have one. */
	backgroundJobId?: string;
	/** The execution of the turn that delegated the run. */
	parentExecutionId: string;
}
