import type {
	AttributeValue,
	BuiltTelemetry,
	BuiltMemory,
	BuiltTool,
	CheckpointStore,
	ExecutionOptions,
	FetchFn,
	MemoryTaskUsageReport,
	RuntimeSkill,
	RuntimeSkillSource,
	ModelConfig as NativeModelConfig,
	ObservationalMemoryConfig,
	ScopedMemoryTaskEvent,
	Telemetry,
	TokenUsage,
	Workspace,
} from '@n8n/agents';
import type { AiGatewayNodeMeta } from '@n8n/ai-utilities/node-catalog';
import type {
	AgentConfigValidationIssueCode,
	AgentToolOutputFile,
	AgentToolSkippedFile,
	AgentJsonConfig,
	AgentSessionStatus,
	AgentSkill,
	AppBinding,
	AppBindingsResponse,
	AppBuildResponse,
	AppResponse,
	McpServerAgentToolCandidate,
	McpServerChangeset,
	McpServerDetailResponse,
	PublishMcpServerDto,
	McpServerNodeTool,
	McpServerResponse,
	McpServerToolCandidate,
	McpServerToolDraftField,
	McpServerToolDetailResponse,
	McpServerToolDraftResponse,
	McpServerSkillCandidatesResponse,
	McpServerToolResponse,
	SaveSkillDto,
	UpdateMcpServerDto,
	UpdateMcpServerToolDto,
	SkillDetail,
	SkillListResponse,
	SkillSaveResponse,
	SkillScope,
	ConnectPublicSkillSource,
	DiscoverPublicSkillSource,
	PublicSkillSourceDiscovery,
	PublicSkillSourceImportCheck,
	SkillSourceConnectResponse,
	SkillSourceListItem,
	EvaluationMetric,
	TaskList,
	InstanceAiApprovalMode,
	InstanceAiPromptConfiguration,
	InstanceAiFileAttachment,
	InstanceAiPermissions,
	InstanceAiSetupItem,
	InstanceAiThreadArtifact,
	McpTool,
	McpToolPermissions,
	McpToolCallRequest,
	McpToolCallResult,
	WorkflowReviewBlockedDetails,
	InstanceAiAgentFeedbackCategory,
	InstanceAiAgentFeedbackSeverity,
} from '@n8n/api-types';
import type { NodeJSON, OutputSchemaLookup, WorkflowJSON } from '@n8n/workflow-sdk';
import type {
	GenericValue,
	IBinaryData,
	IBinaryKeyData,
	IDisplayOptions,
	INodeInputConfiguration,
	INodeTypes,
	ITaskData,
	NodeConnectionType,
	WorkflowEngineType,
} from 'n8n-workflow';
import type { z } from 'zod/v3';

// Service interfaces — dependency inversion so the package stays decoupled from n8n internals.
// The backend module provides concrete implementations via InstanceAiAdapterService.

import type { WorkflowCodeSnapshotInput } from './debug/run-debug-buffer';
import type { DomainAccessTracker } from './domain-access/domain-access-tracker';
import type { InstanceAiEventBus } from './event-bus/event-bus.interface';
import type { Logger } from './logger';
import type { AgentContextInput } from './tools/agent-context.tool';
import type { StartCloudBrowserTask } from './tools/orchestration/start-cloud-browser-task.tool';
import type { McpClientManager } from './mcp/mcp-client-manager';
import type { OrchestratorRunHandoffReason } from './runtime/orchestrator-run-control';
import type { TraceStatus } from './runtime/resumable-stream-executor';
import type { InstanceAiApprovalReviewer } from './approval-review/approval-review';
import type { PatchableThreadMemory } from './storage/thread-patch';
import type { BuilderUsageItem } from './stream/usage-accumulator';
import type {
	conversationHistoryExcerptSchema,
	conversationHistoryMatchSourceSchema,
	conversationHistoryMessageSchema,
	conversationHistoryMessagesResultSchema,
	conversationHistorySearchHitSchema,
	conversationHistorySearchResultSchema,
} from './tools/conversation-history.schema';
import type { IdRemapper, TraceIndex, TraceWriter } from './tracing/trace-replay';
import type {
	VerificationClaim,
	VerificationResult,
	WorkflowBuildOutcome,
	WorkflowLoopAction,
	WorkflowLoopState,
	WorkflowVerificationEvidence,
	WorkflowTriggerVerificationProgress,
} from './workflow-loop/workflow-loop-state';
import type { WorkflowDraftPublisher } from './tools/workflows/workflow-draft-publisher';

// ── Data shapes ──────────────────────────────────────────────────────────────

export type InstanceAiToolRegistry = Map<string, BuiltTool>;

/** A workflow's folder, with its root-relative path. */
export interface WorkflowFolderRef {
	id: string;
	name: string;
	/** Root-relative folder names joined with "/". Equals `name` for a root folder. */
	path: string;
}

/**
 * Why a requested folder did not resolve to exactly one folder. `candidates`
 * are root-relative paths in scope, sorted and capped. They are offered so the
 * caller can ask or retry — never as a substitute result set.
 */
export interface FolderResolutionFailure {
	requested: string;
	/**
	 * `scope-too-wide`: the listing spans more projects than the folder scan
	 * will cover; the caller must pass `projectId`.
	 */
	reason: 'not-found' | 'ambiguous' | 'unsupported' | 'scope-too-wide';
	candidates: string[];
}

export interface WorkflowSummary {
	id: string;
	name: string;
	versionId: string;
	activeVersionId: string | null;
	isArchived: boolean;
	createdAt: string;
	updatedAt: string;
	tags?: string[];
	/**
	 * Owning project. Present only when the listing can span more than one
	 * project — a list narrowed to a single project would repeat it on every row.
	 * Without it, a cross-project listing gives no way to tell which project a
	 * workflow belongs to.
	 */
	project?: { id: string; name: string };
	/**
	 * The folder the workflow sits in. Absent for root-level workflows. Also
	 * absent for every row while folder exploration is off for the run, so the
	 * flag-off rows keep the pre-feature shape.
	 */
	folder?: WorkflowFolderRef;
}

export interface WorkflowDetail extends WorkflowSummary {
	nodes: WorkflowNode[];
	connections: Record<string, unknown>;
	settings?: Record<string, unknown>;
	/** SHA-256 checksum of workflow content fields — used for optimistic-concurrency saves. */
	checksum?: string;
}

export interface WorkflowNode {
	name: string;
	type: string;
	typeVersion?: number;
	parameters?: Record<string, unknown>;
	position: number[];
	webhookId?: string;
}

export interface ExecutionNodeError {
	nodeName: string;
	message?: string;
}

export interface ExecutionResult {
	executionId: string;
	status: 'running' | 'success' | 'error' | 'waiting' | 'unknown';
	data?: Record<string, unknown>;
	/**
	 * Every node that ran, including those whose last run produced zero output
	 * items (`data` omits those). Lets verification tell "ran and returned
	 * nothing" apart from "never reached".
	 *
	 * On a `runStep` result this counts only what ran in *that* execution:
	 * mocked and replayed nodes carry run data without having run, and are
	 * excluded.
	 */
	executedNodeNames?: string[];
	/**
	 * Nodes with pinned data saved on the workflow when this run started. A
	 * reached node in this list output its pinned items instead of executing,
	 * so the run is not a live test of it.
	 */
	workflowPinnedNodeNames?: string[];
	/** Nodes whose output items carry file data, which `data` omits. */
	binaryOutputNodeNames?: string[];
	/**
	 * Time-based Wait nodes that a verification run executed without their
	 * delay. They ran and passed their input through, but did not wait.
	 */
	skippedWaitNodeNames?: string[];
	/** Node-level errors from run data, including continue-on-fail errors. */
	nodeErrors?: ExecutionNodeError[];
	/** Name of the last node the execution processed, when available. */
	lastNodeExecuted?: string;
	/**
	 * Workflow version this execution actually ran, read back from the
	 * execution record. Authoritative: a save landing while the run was in
	 * flight moves the workflow head, but not this. Null for an execution of an
	 * unsaved workflow, absent when the record could not be read.
	 */
	workflowVersionId?: string | null;
	/**
	 * Set when the trigger did not fire from a real event: its output came from
	 * injected `inputData`, verification pin data or, for a webhook trigger, the
	 * empty item that the run starts with. Such a run proves nothing
	 * about the trigger's ingress (auth, payload shape, response mode).
	 */
	injectedTriggerNodeName?: string;
	/**
	 * Set with `injectedTriggerNodeName` when that trigger is a webhook. Every run
	 * gives it test input, so only a real request proves it.
	 */
	injectedTriggerIsWebhook?: boolean;
	/**
	 * Set when n8n redacted this execution's data for the current user, the same
	 * way the executions list in the editor does. Output items are then empty and
	 * errors carry only their type. `reason` is n8n's redaction reason, e.g.
	 * `credential_inaccessible` or `workflow_redaction_policy`.
	 */
	redaction?: ExecutionRedaction;
	/**
	 * Files that the last node of the run returned, stored as conversation
	 * files. Set only when the caller passed `storeOutputFile` to `run`.
	 */
	files?: InstanceAiConversationFile[];
	/** Output files that were not stored, for example because they are too large. The list has a cap. */
	skippedFiles?: InstanceAiSkippedFiles;
	error?: string;
	/** Set when the run was cancelled. The error text does not always say so. */
	cancelled?: boolean;
	startedAt?: string;
	finishedAt?: string;
}

export interface ExecutionRedaction {
	reason: string;
	/**
	 * Whether the user can reveal the data in the editor. Always false for
	 * `credential_inaccessible` and `dynamic_credentials`.
	 */
	canReveal: boolean;
}

/** How a step run produced the target node's input. */
export type StepRunInputMode = 'chain' | 'reused-execution' | 'mocked';

export interface StepExecutionResult extends ExecutionResult {
	/** The node the step targeted. */
	nodeName: string;
	/**
	 * Where the target node's input came from. `mocked` is never evidence that
	 * the workflow works: the items, and the placeholder items on the nodes
	 * above them, are invented.
	 */
	inputMode: StepRunInputMode;
	/**
	 * Nodes whose output was invented so the run could reach the target. Empty
	 * unless `inputMode` is `mocked`.
	 */
	mockedNodeNames: string[];
	/**
	 * Nodes whose output this run carried over from `reusedFromExecutionId`.
	 * Absent unless `inputMode` is `reused-execution`. A node of the reused
	 * execution that sits outside the trigger-to-target subgraph is not listed:
	 * the run never carried it.
	 */
	replayedNodeNames?: string[];
	/** Execution the replayed run data came from. */
	reusedFromExecutionId?: string;
	/**
	 * Nodes that can run the target, when it is a sub-node (a tool, a model, a
	 * memory). The engine runs a sub-node from the node that owns it, so the
	 * input came from that node's input, and `mockInput` fed that node.
	 *
	 * A tool wired to several agents lists them all: n8n runs the step through
	 * one of them, and which one is the engine's choice, not this caller's.
	 * A step run refuses a tool when one of its agents runs above another.
	 */
	ranThroughNodeNames?: string[];
}

export interface NodeOutputBranch {
	/** Position of the output on the node; 0 is the first output. */
	index: number;
	/** Label the node's output pane shows for the output, e.g. a Filter's "Kept" / "Discarded". */
	name?: string;
	/** Item count on this output, before pagination. */
	totalItems: number;
	items: unknown[];
}

export interface NodeOutputResult {
	nodeName: string;
	/**
	 * One entry per output, in output order. Multi-output nodes (Filter, IF,
	 * Switch) keep each output separate, so their items are never merged into
	 * one list.
	 *
	 * A node in the main graph reports its last run. A sub-node (a model, a
	 * memory, a tool) reports every run, because one run is one call its owner
	 * made, and an item's label names the call it came from.
	 */
	outputs: NodeOutputBranch[];
	/** Item count across all outputs. */
	totalItems: number;
	/** Page position over the items of all outputs, first output first. */
	returned: { from: number; to: number };
	/**
	 * Files (binary data) on the returned items, each binary one time. Absent
	 * when they have none.
	 */
	binaryFileCount?: number;
	/**
	 * Files of the returned items, stored as conversation files. Set only when
	 * the caller passed `storeFile`. `passedOn` marks a conversation file that
	 * the run passed on unchanged.
	 */
	files?: InstanceAiStoredWorkflowFile[];
	/** Files of the returned items that were not stored, for example because they are too large. The list has a cap. */
	skippedFiles?: InstanceAiSkippedFiles;
	/**
	 * Runs the node recorded, when it recorded more than one. A sub-node's runs
	 * are all read; a node in the main graph reports the last of them.
	 */
	totalRuns?: number;
	/**
	 * Set when n8n redacted this execution's data for the current user, the same
	 * way the executions list in the editor does. Output items are then empty and
	 * errors carry only their type. `reason` is n8n's redaction reason, e.g.
	 * `credential_inaccessible` or `workflow_redaction_policy`.
	 */
	redaction?: ExecutionRedaction;
}

export interface ResolvedExpressionFailure {
	/** Dot-path into the parameters tree, e.g. "headers.parameters[0].value". */
	path: string;
	/** The raw expression as authored in the node parameters (incl. leading `=`). */
	raw: string;
	/** Error message from the expression engine. */
	error: string;
	/**
	 * `unreconstructable-context` flags failures stemming from expression contexts that
	 * only exist during a live execution (e.g. `$ai`, `$response`, `$request`,
	 * `$pageCount`, `$secrets`). These are expected and not real expression bugs.
	 */
	reason?: 'expression-error' | 'unreconstructable-context';
}

export interface EmptyExpressionResolution {
	/** Dot-path into the parameters tree. */
	path: string;
	/** The raw expression as authored in the node parameters (incl. leading `=`). */
	raw: string;
	/** The resolved value — one of `null`, `undefined`, or `""`. */
	resolved: null | undefined | '';
	/** Set when the expression references a non-reconstructed context var (`$vars`, `$secrets`, `$ai`, `$response`, `$request`, `$pageCount`) */
	reason?: 'unreconstructable-context';
}

export interface ResolvedNodeParametersResult {
	nodeName: string;
	runIndex: number;
	itemIndex: number;
	/**
	 * The node's parameters straight from the execution's workflow snapshot, with
	 * `{{ ... }}` expressions intact. Pair with `resolved` to see which value came
	 * from which expression. `null` when resolution was refused — see `suppressed`.
	 */
	parameters: Record<string, unknown> | null;
	/**
	 * Mirror of `parameters` with each expression leaf replaced by its resolved
	 * value (or `null` if it threw). Oversized leaves are replaced with a
	 * `{ _truncated, preview, originalLength }` marker.
	 *
	 * Returned as a JSON-stringified blob inside `<untrusted_data>` markers —
	 * resolved values can echo content from upstream nodes (webhook bodies,
	 * HTTP responses, etc.) and must be treated as untrusted by the agent.
	 *
	 * `null` when resolution was refused — see `suppressed`.
	 */
	resolved: string | null;
	/** Flat list of expressions that failed to resolve. Empty when all resolved cleanly. */
	failedExpressions: ResolvedExpressionFailure[];
	/**
	 * Expressions that resolved to `null`, `undefined`, or `""` — common cause of
	 * "this node ran but a parameter looked empty". Often the root cause for missing
	 * fields downstream when the runtime did not throw.
	 */
	emptyResolutions: EmptyExpressionResolution[];
	/**
	 * Present only when the resolution was refused: the parameter-values gate is
	 * off, or n8n redacted the execution's data for the current user.
	 */
	suppressed?: 'parameter-values-disabled' | 'execution-redacted';
}

/**
 * Resolved-parameter bundle attached to a debug failedNode.
 * Same payload as `ResolvedNodeParametersResult` minus `nodeName` (redundant —
 * `failedNode.name` already carries it).
 */
export type ResolvedParametersDebugBundle = Omit<
	ResolvedNodeParametersResult,
	'nodeName' | 'suppressed'
>;

export interface ExecutionDebugInfo extends ExecutionResult {
	failedNode?: {
		name: string;
		type: string;
		error: string;
		inputData?: Record<string, unknown> | string;
		/**
		 * Re-resolved parameters for the failed node (parameters tree with expressions
		 * intact + the same tree with expressions substituted + failed/empty expression
		 * lists). Omitted when parameter values are gated off, when resolution itself
		 * errors (debug must not fail), or when the snapshot lacks node-type info.
		 */
		resolvedParameters?: ResolvedParametersDebugBundle;
	};
	nodeTrace: Array<{
		name: string;
		type: string;
		status: 'success' | 'error';
		startedAt?: string;
		finishedAt?: string;
	}>;
}

export interface CredentialSummary {
	id: string;
	name: string;
	type: string;
	description?: string | null;
}

export interface CredentialDetail extends CredentialSummary {
	// NOTE: never include decrypted credential data
	nodesWithAccess?: Array<{ nodeType: string }>;
}

export interface NodeSummary {
	name: string;
	displayName: string;
	description: string;
	group: string[];
	version: number;
	/** Present when the node is reachable via n8n Connect on this instance. */
	aiGateway?: AiGatewayNodeMeta;
}

/**
 * Re-exported from `@n8n/ai-utilities/node-catalog`, which owns the definition
 * because the shared node search engine reads it. Kept exported here so this
 * package's consumers have one import site for the Instance AI types.
 */
export type { AiGatewayNodeMeta };

export interface NodeDescription extends NodeSummary {
	properties: Array<{
		displayName: string;
		name: string;
		type: string;
		required?: boolean;
		description?: string;
		default?: unknown;
		options?: Array<{ name: string; value: string | number | boolean }>;
		displayOptions?: IDisplayOptions;
	}>;
	credentials?: Array<{
		name: string;
		required?: boolean;
		displayOptions?: Record<string, unknown>;
	}>;
	inputs: string[];
	outputs: string[];
	webhooks?: unknown[];
	polling?: boolean;
	triggerPanel?: unknown;
	aiGateway?: AiGatewayNodeMeta;
	unavailable?: string;
}

// ── Service interfaces ───────────────────────────────────────────────────────

export interface WorkflowVersionSummary {
	versionId: string;
	name: string | null;
	description: string | null;
	authors: string;
	createdAt: string;
	autosaved: boolean;
	isActive: boolean;
	isCurrentDraft: boolean;
}

export interface WorkflowVersionDetail extends WorkflowVersionSummary {
	nodes: WorkflowNode[];
	connections: Record<string, unknown>;
}

export type WorkflowListStatus = 'active' | 'archived' | 'all';

export interface WorkflowListResult {
	/** The page of workflows, capped by `limit`. */
	workflows: WorkflowSummary[];
	/** Total workflows matching every requested filter, ignoring `limit`. */
	total: number;
	/**
	 * Total workflows in scope with the `query` name filter removed — what an
	 * unfiltered list of the same status and scope would return. Equals `total`
	 * when no `query` was given. Lets callers tell a name-filtered subset apart
	 * from the full inventory.
	 */
	totalInScope: number;
	/**
	 * Present only when a folder was requested and did not resolve. `workflows`
	 * is then empty on purpose: a wider set must never stand in for the folder.
	 */
	folderResolution?: FolderResolutionFailure;
}

/**
 * What the workflows in scope are built out of. The cheap rung of preference discovery:
 * `nodeTypes` answers "what does this project reach for" without opening a workflow, and
 * `workflows` names the ones using a given type so one read gets the current house style.
 */
export interface NodeUsageResult {
	/** Indexed, non-archived workflows in scope — the denominator for every count. */
	workflowsInScope: number;
	/** Set when no `nodeType` was asked for: every node type in use, most-used first. */
	nodeTypes?: Array<{ nodeType: string; workflowCount: number }>;
	/** Set when a `nodeType` was asked for: the workflows using it, most recently updated first. */
	workflows?: Array<{ workflowId: string; name: string; updatedAt: string }>;
	/** True when the limit cut the list short, so a partial answer is never read as the whole. */
	truncated?: boolean;
}

export interface InstanceAiWorkflowService {
	list(options?: {
		query?: string;
		limit?: number;
		status?: WorkflowListStatus;
		scope?: 'project' | 'instance';
		/**
		 * Restrict the listing to one project, overriding `scope`. A read-only
		 * narrowing of what the caller can already reach: the adapter passes it as a
		 * filter on top of the user's own read permissions, so it can never widen
		 * access. Writes stay locked to the thread's bound project regardless.
		 */
		projectId?: string;
		/**
		 * Keep only workflows containing at least one node of these types
		 * (`n8n-nodes-base.slack`). Resolved from the dependency index, so it matches what a
		 * workflow actually contains rather than what its name suggests, and costs one join
		 * instead of a fetch per workflow.
		 */
		nodeTypes?: string[];
		/**
		 * Restrict to one folder, named the way the user named it ("Clients/Acme",
		 * "Acme"). Resolved strictly: exact path, exact name, path suffix. Never
		 * fuzzy. Ignored while folder exploration is off for the run.
		 */
		folderPath?: string;
		/** Restrict to one folder by id, when a prior listing supplied it. */
		folderId?: string;
		/** Include nested subfolders. Defaults to true. */
		recursive?: boolean;
	}): Promise<WorkflowListResult>;
	/**
	 * Node-type usage across the workflows in scope, read from the dependency index rather than by
	 * fetching workflows. Without `nodeType` it returns the histogram; with one, the workflows using
	 * it. Node types only — parameter-level house style still needs a `get`.
	 *
	 * Optional: present only where the host wires the index behind it.
	 */
	nodeUsage?(options?: {
		nodeType?: string;
		limit?: number;
		scope?: 'project' | 'instance';
		projectId?: string;
	}): Promise<NodeUsageResult>;
	get(workflowId: string): Promise<WorkflowDetail>;
	/** Get the workflow as the SDK's WorkflowJSON (full node data for generateWorkflowCode).
	 *  Pass a versionId to get a past version's graph instead of the current draft. */
	getAsWorkflowJSON(workflowId: string, versionId?: string): Promise<WorkflowJSON>;
	/**
	 * Names and item counts of nodes carrying pinned data on the saved workflow.
	 * Deliberately a summary next to the WorkflowJSON rather than part of it:
	 * pin payloads can be huge, and a JSON that round-trips through
	 * `updateFromWorkflowJSON` must stay pin-free so agent saves keep clearing
	 * stale pins instead of re-persisting them.
	 */
	getPinnedDataSummary?(
		workflowId: string,
	): Promise<Array<{ nodeName: string; itemCount: number }>>;
	/** Cheap version-only lookup. The adapter projects just `versionId`,
	 *  `activeVersionId` and `updatedAt` from the workflow row, skipping
	 *  `nodes`/`connections`/etc. Use to validate per-session caches when the
	 *  body isn't needed, or to compare the draft against the published
	 *  version. `activeVersionId` is null while the workflow is unpublished. */
	getWorkflowHead(
		workflowId: string,
	): Promise<{ versionId: string; activeVersionId: string | null; updatedAt: number }>;
	/** Single fetch returning the SDK WorkflowJSON together with the version it
	 *  was derived from. Use on cache miss (or drift) so the fresh body and the
	 *  versionId you'll pin to it land in one round-trip. */
	getWorkflowSnapshot(
		workflowId: string,
	): Promise<{ json: WorkflowJSON; versionId: string; updatedAt: number }>;
	/**
	 * Create a workflow from SDK-produced WorkflowJSON (full NodeJSON with typeVersion, credentials, etc.).
	 *
	 * `folderPath` / `folderId` place the new workflow in a folder of the bound
	 * project, resolved with the same strict rules as `list`. An unresolved folder
	 * throws `FolderResolutionError` before anything is written: a workflow left at
	 * the root when the user named a folder is a silent degradation. Ignored while
	 * folder exploration is off for the run. The returned detail carries `folder`
	 * when the workflow was placed.
	 */
	createFromWorkflowJSON(
		json: WorkflowJSON,
		options?: { markAsAiTemporary?: boolean; folderPath?: string; folderId?: string },
	): Promise<WorkflowDetail>;
	/** Update a workflow from SDK-produced WorkflowJSON. */
	updateFromWorkflowJSON(
		workflowId: string,
		json: WorkflowJSON,
		options?: { expectedChecksum?: string },
	): Promise<WorkflowDetail>;
	archive(workflowId: string): Promise<void>;
	unarchive(workflowId: string): Promise<void>;
	/**
	 * Clear the AI-builder temporary marker on a workflow — used to promote the
	 * main deliverable so the run-finish reap leaves it alone.
	 */
	clearAiTemporary(workflowId: string): Promise<void>;
	/**
	 * Archive the workflow only if it still carries the AI-builder temporary
	 * marker. Check-and-archive used by the run-finish reap so a main
	 * workflow whose marker was cleared survives even if its id is still in
	 * the orchestrator's in-memory created-set.
	 */
	archiveIfAiTemporary(workflowId: string): Promise<boolean>;
	publish(
		workflowId: string,
		options?: { versionId?: string; name?: string; description?: string },
	): Promise<{ activeVersionId: string }>;
	unpublish(workflowId: string): Promise<void>;
	/**
	 * The workflow review rule that blocks publishing this version (the draft when omitted), or
	 * undefined when the version may go live. Absent when the host has no review rules.
	 */
	getPublishReviewBlock?(
		workflowId: string,
		versionId?: string,
	): Promise<WorkflowReviewBlockedDetails['reason'] | undefined>;
	/** List version history for a workflow (metadata only, no nodes/connections). */
	listVersions?(
		workflowId: string,
		options?: { limit?: number; skip?: number },
	): Promise<WorkflowVersionSummary[]>;
	/** Get full details of a specific version (including nodes and connections). */
	getVersion?(workflowId: string, versionId: string): Promise<WorkflowVersionDetail>;
	/** Restore the current draft and return its saved revision and publication state. */
	restoreVersion?(workflowId: string, versionId: string): Promise<WorkflowDetail>;
	/** Update name/description of a workflow version (licensed: namedVersions). */
	updateVersion?(
		workflowId: string,
		versionId: string,
		data: { name?: string | null; description?: string | null },
	): Promise<void>;
	/** Per-node `ITaskData[]` of the workflow's most recent execution.
	 *  Equivalent to `workflowsStore.getWorkflowRunData` on the canvas — used by
	 *  workflow validation to detect previously-failed nodes. Returns `null`
	 *  when the workflow has no execution history or the caller has no access. */
	getLatestRunData?(workflowId: string): Promise<Record<string, ITaskData[]> | null>;
}

export interface ExecutionSummary {
	id: string;
	workflowId: string;
	workflowName: string;
	status: string;
	startedAt: string;
	finishedAt?: string;
	mode: string;
	/**
	 * Workflow version this execution ran. Compare it with the workflow's
	 * `activeVersionId` to tell a run of the published version from a run of a
	 * draft. Null for executions of an unsaved workflow, and on rows recorded
	 * before the column existed.
	 */
	workflowVersionId?: string | null;
}

export interface InstanceAiExecutionService {
	list(options?: {
		workflowId?: string;
		status?: string;
		limit?: number;
	}): Promise<ExecutionSummary[]>;
	run(
		workflowId: string,
		inputData?: Record<string, unknown>,
		options?: {
			timeout?: number;
			verificationPinData?: Record<string, unknown[]>;
			/** When set, execute this specific trigger node instead of auto-detecting. */
			triggerNodeName?: string;
			/**
			 * Marks the run as a build verification rather than a run the user asked
			 * for. Verification uses a production execution mode so triggers behave
			 * realistically, which would otherwise make a failed attempt dispatch the
			 * workflow's error workflow as if production had broken.
			 */
			isVerificationRun?: boolean;
			/**
			 * Connections removed from this run's ephemeral workflow copy (the saved
			 * workflow is untouched). Used to sever a loop edge so scripted wait-gate
			 * verification passes are acyclic.
			 */
			omitConnections?: Array<{ source: string; target: string }>;
			abortSignal?: AbortSignal;
			/**
			 * Binary data for the trigger item, by binary property name. The run
			 * gives it to the trigger together with `inputData`, and grants the run
			 * read access to each stored binary here. Build it only from
			 * `InstanceAiStoredFileReader.readBinary`, never from model input.
			 */
			binary?: IBinaryKeyData;
			/**
			 * Store each file that the last node of the run returned as a
			 * conversation file. The result lists them in `files`.
			 */
			storeOutputFile?: InstanceAiStoreWorkflowFile;
		},
	): Promise<ExecutionResult>;
	/**
	 * Run one node of a saved workflow — the canvas "Execute step".
	 *
	 * The run happens on the real workflow, so expressions that reference other
	 * nodes resolve, sub-nodes come along, and the execution lands in the
	 * workflow's history where `getNodeOutput` and the user's canvas can see it.
	 *
	 * The target's input comes from one of three places:
	 * - `reuseExecutionId` — replay a past run's data and re-run only the target.
	 * - neither option — run every ancestor that has no data yet, then the target.
	 * - `mockInput` — supply the input and skip the ancestors entirely.
	 *
	 * A sub-node has no input of its own, so these options apply to the node that
	 * runs it. A tool's own arguments come from `toolArguments` instead.
	 *
	 * The first two say something about the workflow, because the input is data
	 * the workflow really produced. `mockInput` says something about the node
	 * alone, which is what you want when isolating it — but a caller must not
	 * read a mocked result as evidence about the chain.
	 */
	runStep?(
		workflowId: string,
		nodeName: string,
		options?: {
			/**
			 * Replay this execution's run data instead of running the ancestors
			 * again. The execution must belong to the same workflow.
			 */
			reuseExecutionId?: string;
			/**
			 * Items to feed the target node, which skips every node above it.
			 * Applied to each of the target's direct inputs. The `binary` entries of
			 * an item point to stored bytes, such as a conversation file.
			 */
			mockInput?: Array<{ json: Record<string, unknown>; binary?: IBinaryKeyData }>;
			/**
			 * Arguments for a tool target — the values an agent would fill from its
			 * `$fromAI` calls. A string for a tool that takes one free-text input.
			 *
			 * Required when the tool declares `$fromAI` arguments: the
			 * implementation rejects the call rather than run the tool on empty ones.
			 * A tool with no such arguments needs nothing here.
			 */
			toolArguments?: Record<string, unknown> | string;
			/** Run a past version's graph instead of the current draft. */
			versionId?: string;
			timeout?: number;
			abortSignal?: AbortSignal;
		},
	): Promise<StepExecutionResult>;
	getStatus(executionId: string): Promise<ExecutionResult>;
	getResult(executionId: string): Promise<ExecutionResult>;
	stop(executionId: string): Promise<{ success: boolean; message: string }>;
	getDebugInfo(executionId: string): Promise<ExecutionDebugInfo>;
	getNodeOutput(
		executionId: string,
		nodeName: string,
		options?: {
			startIndex?: number;
			maxItems?: number;
			/**
			 * Store each file of the returned items as a conversation file. The
			 * result lists them in `files`.
			 */
			storeFile?: InstanceAiStoreWorkflowFile;
		},
	): Promise<NodeOutputResult>;
	/**
	 * Re-resolve a node's parameter expressions against a saved execution's data.
	 * Server-side replay of the editor's resolved-parameter view, so the agent can
	 * see exactly what each parameter resolved to (and which expressions failed)
	 * for a given item in a past run.
	 */
	getResolvedNodeParameters(
		executionId: string,
		nodeName: string,
		options?: { itemIndex?: number; runIndex?: number },
	): Promise<ResolvedNodeParametersResult>;
}

export type ExecuteNodeResult =
	| {
			status: 'success';
			/** Serialized output items, wrapped in the untrusted-data boundary tag. */
			output: string;
			truncated?: { totalItems: number; shownItems: number; message: string };
			outputSuppressed?: string;
			/** Set when n8n redacted the run's data for the user. `output` is then empty. */
			redaction?: ExecutionRedaction;
			/**
			 * Files of the output items, stored as conversation files. Set only when
			 * the caller passed `storeOutputFile`.
			 */
			files?: InstanceAiConversationFile[];
			/** Output files that were not stored, for example because they are too large. The list has a cap. */
			skippedFiles?: InstanceAiSkippedFiles;
	  }
	| {
			status: 'error';
			error: { message: string; description?: string; nodeErrorType?: string };
			/** Set when n8n redacted the run's data for the user. Only the error type remains. */
			redaction?: ExecutionRedaction;
	  };

/** Executes a single node standalone through the regular execution engine.
 *  The request mirrors a workflow-sdk node (`{ type, version, config }`). */
export interface InstanceAiExecuteNodeService {
	execute(request: {
		type: string;
		version: number;
		config: {
			parameters: Record<string, unknown>;
			credentials?: Record<
				string,
				{ id: string | null; name: string; __aiGatewayManaged?: boolean }
			>;
		};
		/** `binary` of an item points to stored bytes, such as a conversation file. */
		input?: Array<{ json: Record<string, unknown>; binary?: IBinaryKeyData }>;
		/**
		 * Store each file of the output items as a conversation file. The result
		 * lists them in `files`.
		 */
		storeOutputFile?: InstanceAiStoreWorkflowFile;
		timeoutMs?: number;
	}): Promise<ExecuteNodeResult>;
}

export interface CredentialTypeSearchResult {
	type: string;
	displayName: string;
	/** The type's own n8n docs page, so a scope/setup answer can be grounded in one
	 *  `n8n-docs` lookup instead of recalled. Absent when the class won't load. */
	documentationUrl?: string;
}

/** An HTTP-usable credential type with the API host(s) it authenticates against,
 *  derived from credential metadata. Used to steer the builder toward predefined
 *  credentials instead of generic auth. */
export interface CredentialHostInfo {
	type: string;
	displayName?: string;
	hosts: string[];
}

export interface InstanceAiCredentialService {
	updateDescription(credentialId: string, description: string | null): Promise<void>;
	/**
	 * List credentials.
	 *
	 * Without `workflowId` / `projectId`: returns every credential the user has
	 * read access to anywhere in the instance. Use this for informational lookups.
	 *
	 * With `workflowId` or `projectId`: returns only credentials usable in that
	 * workflow / project (the same scoping the editor's credential picker uses).
	 * Use this whenever the result feeds a setup card the user will pick from —
	 * the save path enforces the same scope and will reject anything outside it.
	 */
	list(options?: {
		type?: string;
		workflowId?: string;
		projectId?: string;
	}): Promise<CredentialSummary[]>;
	get(credentialId: string): Promise<CredentialDetail>;
	delete(credentialId: string): Promise<void>;
	test(credentialId: string): Promise<{ success: boolean; message?: string }>;
	/** Whether a credential type has a test function. When false, skip testing. */
	isTestable?(credentialType: string): Promise<boolean>;
	/** Whether a stored credential carries any values at all — `blank` when every
	 *  text field its type declares is empty. Non-secret: only the verdict crosses
	 *  the boundary, never the data. Tells an empty binding from a real one for the
	 *  types that declare no connection test (generic auth). */
	getCredentialFillState?(credentialId: string): Promise<'blank' | 'filled' | 'unknown'>;
	getDocumentationUrl?(credentialType: string): Promise<string | null>;
	getCredentialFields?(
		credentialType: string,
	): CredentialFieldInfo[] | Promise<CredentialFieldInfo[]>;
	/** Search available credential types by keyword. Returns matching types with display names. */
	searchCredentialTypes?(query: string): Promise<CredentialTypeSearchResult[]>;
	/** Whether a credential type with this exact registered name exists on the instance. */
	credentialTypeExists?(credentialType: string): Promise<boolean>;
	/** HTTP-usable credential types with the API host(s) they authenticate against,
	 *  derived from credential metadata. Powers steering generic HTTP-node auth toward
	 *  a predefined credential when one already exists for the target service. */
	listHttpCredentialHosts?(): Promise<CredentialHostInfo[]>;
	/** For Templated Custom Auth credentials only: the service host each credential
	 *  was created for (its recipe's `serviceHost`), by credential id — `null` for
	 *  untagged/legacy ones. Non-secret metadata; never exposes credential data.
	 *  Powers same-service filtering of setup candidates for the shared type. */
	getTemplatedCredentialHosts?(credentialIds: string[]): Promise<Record<string, string | null>>;
	getAccountContext?(credentialId: string): Promise<{ accountIdentifier?: string }>;
	/** Whether the given credential type is supported by AI Gateway. */
	isAiGatewayCredentialType?(credType: string): Promise<boolean>;
	/** Why AI Gateway cannot serve a credential type it covers on this node, or
	 *  undefined when it can or does not cover the type. Applies the rule the
	 *  engine applies when the workflow runs: node type, type version, action
	 *  (with node defaults applied) and hidden properties. */
	getAiGatewayNodeRejection?(
		node: Pick<NodeJSON, 'type' | 'typeVersion' | 'parameters'>,
		credType: string,
	): Promise<string | undefined>;
	/** Current AI Gateway wallet, or `null` when Connect is off or the fetch failed. */
	getAiGatewayWallet?(): Promise<{ balance: number } | null>;
	/** List all credential types supported by n8n Connect on this instance. */
	listAiGatewayCredentialTypes?(): Promise<string[]>;
	/** Whether the credential type is an OAuth type whose client the instance
	 *  provides via credential overwrites (managed OAuth) — the editor offers
	 *  one-click connect for these instead of an API-key form. */
	isManagedOAuthCredentialType?(credType: string): Promise<boolean>;
}

export interface CredentialFieldInfo {
	name: string;
	displayName: string;
	type: string;
	required: boolean;
	description?: string;
	password?: boolean;
	redactJsonLeaves?: boolean;
}

export interface McpRegistryServerSummary {
	slug: string;
	title: string;
	description: string;
	tools: string[];
}

export interface McpRegistryConnectServerSummary extends McpRegistryServerSummary {
	usesCredentials: Array<{
		credentialType: string;
		name: string;
		value: string;
	}>;
}

/** A service the user connected, with those of its tools that reached the agent.
 *  Named by slug, which is also what the MCP tools accept as an argument. */
export interface ConnectedMcpService {
	slug: string;
	toolNames: string[];
}

/** One activity-log entry, flattened for the agent. `at` is ISO so the model can reason on it. */
export interface InstanceAiActivityEntry {
	id: number;
	at: string;
	category: string;
	action: string;
	resourceType?: string;
	resourceId?: string;
	resourceName?: string;
	/** Whether the user in this conversation is the one who did it. */
	byCurrentUser: boolean;
	detail?: Record<string, unknown>;
}

/**
 * An entry in full, plus the rest of what the log knows about the same resource. Deliberately not
 * the live record: `get_workflow` and `list_credentials` already fetch those, and the entry carries the ids
 * to call them with.
 */
export interface InstanceAiActivityExpansion {
	entry: InstanceAiActivityEntry;
	/** Other entries for the same resource, newest first. Empty when the entry names no resource. */
	resourceHistory: InstanceAiActivityEntry[];
	/** The call that fetches the live record, when one applies. */
	liveRecordHint?: string;
}

/**
 * Reads the activity log the agent is handed a window of at the start of a turn. Bound to one
 * conversation's user and project by the adapter, so the tool cannot widen its own scope.
 */
export interface InstanceAiActivityService {
	list(input: {
		limit: number;
		category?: string;
		resourceId?: string;
		beforeId?: number;
	}): Promise<InstanceAiActivityEntry[]>;
	/** Null when the id is pruned or out of scope — the two are indistinguishable on purpose. */
	expand(id: number): Promise<InstanceAiActivityExpansion | null>;
}

export interface InstanceAiMcpService {
	search(queries: string[]): Promise<McpRegistryServerSummary[]>;
	getServers(slugs: string[]): Promise<McpRegistryConnectServerSummary[]>;
	listConnections(): Promise<Array<{ slug: string }>>;
}

export interface ExploreResourcesParams {
	nodeType: string;
	version: number;
	methodName: string;
	methodType: 'listSearch' | 'loadOptions';
	credentialType: string;
	credentialId: string;
	filter?: string;
	paginationToken?: string;
	currentNodeParameters?: Record<string, unknown>;
}

export interface ExploreResourcesResult {
	results: Array<{
		name: string;
		value: string | number | boolean;
		url?: string;
		description?: string;
	}>;
	paginationToken?: string;
	/** The `@builderHint` from the node property whose method was queried, if any.
	 *  Surfaced alongside results so agents that skip the `type-definition` step
	 *  still receive selection guidance at the point of decision. */
	builderHint?: string;
}

export interface ResolveParameterOptionsParams {
	nodeType: string;
	version: number;
	parameterPath: string;
	nodeParameters?: Record<string, unknown>;
	credentials?: Record<string, { id: string; name: string }>;
	credentialType?: string;
	credentialId?: string;
	filter?: string;
	paginationToken?: string;
}

export type ResolveParameterOptionsResult =
	| {
			ok: true;
			kind: 'resourceLocator' | 'loadOptionsMethod' | 'loadOptionsRouting';
			parameterPath: string;
			methodName?: string;
			mode?: string;
			results: Array<{
				name: string;
				value: string | number | boolean;
				url?: string;
				description?: string;
				parameterValue: unknown;
			}>;
			paginationToken?: string;
			builderHint?: string;
	  }
	| {
			ok: false;
			code:
				| 'node_type_not_found'
				| 'parameter_not_found'
				| 'not_dynamic_selector'
				| 'missing_credentials'
				| 'lookup_failed';
			message: string;
			dynamicParameters?: Array<{
				path: string;
				type: string;
				method: string;
			}>;
			credentialSlots?: Array<{
				credentialType: string;
				credentialSlot: string;
				displayName?: string;
			}>;
	  };

/**
 * A resource-locator value the connected credential can't reach. Identifies the
 * parameter and the offending value only — list the values it *can* reach with
 * `exploreResources`, which runs the same lookup.
 */
export interface UnavailableLocatorValue {
	/** Parameter name, as declared by the node. */
	name: string;
	displayName: string;
	/** The configured value the credential can't reach. Left in place; repair is the caller's. */
	currentValue: string;
}

export interface RestrictedNodeMatch {
	name: string;
	displayName: string;
	reason: string;
}

export interface InstanceAiNodeService {
	listAvailable(options?: { query?: string; gatewayCreditsOnly?: boolean }): Promise<NodeSummary[]>;
	getDescription(
		nodeType: string,
		version?: number,
		options?: { includeGatewayMetadata?: boolean },
	): Promise<NodeDescription>;
	/** Only for explaining policy restrictions in explicit name searches. */
	listRestrictedNodes?(): Promise<RestrictedNodeMatch[]>;
	/** Return all node types with the richer fields needed by NodeSearchEngine. */
	listSearchable(): Promise<SearchableNodeDescription[]>;
	/** Return the TypeScript type definition for a node, resolved by the host n8n instance. */
	getNodeTypeDefinition?(
		nodeType: string,
		options?: {
			version?: string;
			resource?: string;
			operation?: string;
			mode?: string;
		},
	): Promise<{
		content: string;
		version?: string;
		error?: string;
		builderHint?: string;
		/** The node type is retired. It still works, but it shouldn't be used anymore at anything new. */
		deprecated?: boolean;
		/** Set when a disabled module or a policy makes this node unavailable. */
		unavailable?: string;
		aiGateway?: AiGatewayNodeMeta;
		webhooks?: unknown[];
		polling?: boolean;
		triggerPanel?: unknown;
	} | null>;
	/**
	 * List the resource/operation discriminators of a node, or the operations of a node
	 * without resources. Null for flat nodes and mode-split nodes.
	 */
	listDiscriminators?(
		nodeType: string,
	): Promise<
		{ resources: Array<{ name: string; operations: string[] }> } | { operations: string[] } | null
	>;
	/** Query real resources via a node's listSearch or loadOptions methods (e.g. list spreadsheets, models). */
	exploreResources?(params: ExploreResourcesParams): Promise<ExploreResourcesResult>;
	resolveParameterOptions?(
		params: ResolveParameterOptionsParams,
	): Promise<ResolveParameterOptionsResult>;
	/**
	 * Report resource-locator parameters whose current value the given credential can't
	 * reach. A credential can narrow a parameter's value space after the value was chosen —
	 * the managed free-OpenAI-credits credential only proxies an allowlisted subset of
	 * models — which is otherwise invisible until the workflow runs and fails. Reports the
	 * unusable value only; list the usable ones with `exploreResources` if needed.
	 */
	findUnavailableLocatorValues?(params: {
		nodeType: string;
		version: number;
		credentialType: string;
		credentialId: string;
		parameters: Record<string, unknown>;
	}): Promise<UnavailableLocatorValue[]>;
	/** Compute parameter issues for a node (mirrors builder's NodeHelpers.getNodeParametersIssues). */
	getParameterIssues?(
		nodeType: string,
		typeVersion: number,
		parameters: Record<string, unknown>,
	): Promise<Record<string, string[]>>;
	/** Return all credential types a node requires (displayable + dynamic + assigned). */
	getNodeCredentialTypes?(
		nodeType: string,
		typeVersion: number,
		parameters: Record<string, unknown>,
		existingCredentials?: Record<string, unknown>,
	): Promise<string[]>;
	/** Resolve a node's input definitions in the context of a full workflow so
	 *  expression-based dynamic inputs evaluate against current parameter values.
	 *  Mirrors NodeHelpers.getNodeInputs. Returns the same post-evaluation shape
	 *  as INodeTypeDescription['inputs']. Used by workflow validation to detect
	 *  required-but-unconnected inputs (e.g. AI Agent missing language model). */
	getResolvedNodeInputs?(
		workflow: WorkflowJSON,
		nodeName: string,
	): Promise<Array<NodeConnectionType | INodeInputConfiguration>>;
}

/** Richer node type shape that includes inputs, outputs, codex, and builderHint.
 *  Returned by `listSearchable()` and consumed by `NodeSearchEngine`. */
export interface SearchableNodeDescription {
	name: string;
	displayName: string;
	description: string;
	version: number | number[];
	/** Version a new node gets, when it is not the latest one. */
	defaultVersion?: number;
	inputs: string[] | string;
	outputs: string[] | string;
	codex?: { alias?: string[] };
	builderHint?: {
		searchHint?: string;
		inputs?: Record<string, { required: boolean; displayOptions?: Record<string, unknown> }>;
		outputs?: Record<string, { required?: boolean; displayOptions?: Record<string, unknown> }>;
	};
	aiGateway?: AiGatewayNodeMeta;
}

// ── Data table shapes ────────────────────────────────────────────────────────

export interface DataTableSummary {
	id: string;
	name: string;
	projectId?: string;
	columns: Array<{ id: string; name: string; type: string }>;
	createdAt: string;
	updatedAt: string;
}

export interface DataTableReference {
	id: string;
	name: string;
	projectId: string;
}

export interface DataTableColumnInfo {
	id: string;
	name: string;
	type: 'string' | 'number' | 'boolean' | 'date';
	index: number;
}

export interface DataTableFilterInput {
	type: 'and' | 'or';
	filters: Array<{
		columnName: string;
		condition: 'eq' | 'neq' | 'like' | 'ilike' | 'gt' | 'gte' | 'lt' | 'lte';
		value: string | number | boolean | null;
	}>;
}

// ── Data table service ───────────────────────────────────────────────────────

/**
 * Optional disambiguator accepted by every id-based data-table service call.
 * When the orchestrator passes a table NAME instead of a UUID, the adapter's
 * resolver filters the name lookup to this project so collisions across
 * projects don't require the orchestrator to guess the right UUID. When the
 * orchestrator passes a UUID AND a mismatched `projectId`, the adapter rejects
 * the call (the resolver never silently drops `projectId`).
 */
export interface DataTableIdOptions {
	projectId?: string;
}

export type DataTableReferencePermission = 'read' | 'readRow' | 'writeRow' | 'update' | 'delete';

export type InstanceAiPreferenceWriteRejection =
	| 'too_long'
	| 'scope_full'
	| 'duplicate'
	| 'not_permitted'
	| 'blocked_by_admin'
	| 'failed';

export interface InstanceAiSavedPreference {
	id: string;
	content: string;
	/** The tool writes `user`. A later fact from the card can move the row, so the type is wide. */
	scope: 'user' | 'project' | 'instance';
	projectId?: string | null;
	/** The owner of a user-scoped row. An edit from the card must name it. */
	userId?: string | null;
}

/** A cap refusal always carries the cap and the measured value, so the model can fit under it. */
export type InstanceAiPreferenceWriteRefusal =
	| {
			reason: 'too_long' | 'scope_full';
			message: string;
			/** Characters for `too_long`, rows for `scope_full`. */
			limit: number;
			/** The text length, or the rows already saved. */
			actual: number;
	  }
	| {
			reason: Exclude<InstanceAiPreferenceWriteRejection, 'too_long' | 'scope_full'>;
			message: string;
	  };

export type InstanceAiPreferenceWriteResult =
	| { ok: true; preference: InstanceAiSavedPreference }
	| ({ ok: false } & InstanceAiPreferenceWriteRefusal);

export interface InstanceAiPreferenceService {
	create(input: { content: string; scope: 'user' }): Promise<InstanceAiPreferenceWriteResult>;
	/** Record a rejection the tool decided before calling `create` (blocked, too long, blank). */
	recordRejection(
		reason: InstanceAiPreferenceWriteRejection,
		textLength: number,
		scope: 'user',
	): void;
}

/** One report from the `send_feedback` tool. */
export interface InstanceAiAgentFeedback {
	category: InstanceAiAgentFeedbackCategory;
	severity: InstanceAiAgentFeedbackSeverity;
	summary: string;
	toolName?: string;
	threadId?: string;
	runId?: string;
}

export interface InstanceAiAgentFeedbackService {
	/** Records the report for the n8n team. Nothing replies to it. */
	send(feedback: InstanceAiAgentFeedback): void;
}

export interface InstanceAiSkillService {
	assistantSkillsEnabled: boolean;
	workflowsInSkillsEnabled?: boolean;
	sources?: {
		list(): Promise<SkillSourceListItem[]>;
		discover(input: DiscoverPublicSkillSource): Promise<PublicSkillSourceDiscovery>;
		/** What an import of the selection does, before the user approves it. Stores nothing. */
		checkImport(input: ConnectPublicSkillSource): Promise<PublicSkillSourceImportCheck>;
		connect(input: ConnectPublicSkillSource): Promise<SkillSourceConnectResponse>;
	};
	list(options: {
		query?: string;
		scope?: SkillScope;
		projectId?: string;
		attachableToAgentId?: string;
		limit: number;
		skip: number;
	}): Promise<SkillListResponse>;
	get(skillId: string): Promise<SkillDetail>;
	create(input: {
		scope: 'project' | 'instance';
		projectId?: string;
		skill: Omit<AgentSkill, 'allowedTools'>;
		availableToAssistant?: boolean;
	}): Promise<SkillDetail>;
	update(skillId: string, input: SaveSkillDto): Promise<SkillSaveResponse>;
	delete(skillId: string): Promise<void>;
}

export interface InstanceAiDataTableService {
	list(options?: { projectId?: string }): Promise<DataTableSummary[]>;
	create(
		name: string,
		columns: Array<{ name: string; type: 'string' | 'number' | 'boolean' | 'date' }>,
		options?: { projectId?: string },
	): Promise<DataTableSummary>;
	delete(dataTableId: string, options?: DataTableIdOptions): Promise<void>;
	resolveTableReference?(
		dataTableId: string,
		options?: DataTableIdOptions & { permission?: DataTableReferencePermission },
	): Promise<DataTableReference>;
	getSchema(dataTableId: string, options?: DataTableIdOptions): Promise<DataTableColumnInfo[]>;
	addColumn(
		dataTableId: string,
		column: { name: string; type: 'string' | 'number' | 'boolean' | 'date' },
		options?: DataTableIdOptions,
	): Promise<DataTableColumnInfo>;
	deleteColumn(dataTableId: string, columnId: string, options?: DataTableIdOptions): Promise<void>;
	renameColumn(
		dataTableId: string,
		columnId: string,
		newName: string,
		options?: DataTableIdOptions,
	): Promise<void>;
	queryRows(
		dataTableId: string,
		options?: {
			filter?: DataTableFilterInput;
			limit?: number;
			offset?: number;
			projectId?: string;
		},
	): Promise<{ count: number; data: Array<Record<string, unknown>> }>;
	insertRows(
		dataTableId: string,
		rows: Array<Record<string, unknown>>,
		options?: DataTableIdOptions,
	): Promise<{ insertedCount: number; dataTableId: string; tableName: string; projectId: string }>;
	updateRows(
		dataTableId: string,
		filter: DataTableFilterInput,
		data: Record<string, unknown>,
		options?: DataTableIdOptions,
	): Promise<{ updatedCount: number; dataTableId: string; tableName: string; projectId: string }>;
	deleteRows(
		dataTableId: string,
		filter: DataTableFilterInput,
		options?: DataTableIdOptions,
	): Promise<{ deletedCount: number; dataTableId: string; tableName: string; projectId: string }>;
}

/**
 * An app with `url`, the address where it is served once published.
 * `publishedUrl` stays null until then.
 */
export type InstanceAiApp = AppResponse & { url: string | null };

export interface InstanceAiAppService {
	createApp(input: {
		name: string;
		namespace: string;
		id?: string;
	}): Promise<InstanceAiApp>;
	listApps(query: { name?: string }): Promise<{ data: InstanceAiApp[]; count: number }>;
	getApp(appId: string): Promise<InstanceAiApp>;
	findApp(appId: string): Promise<InstanceAiApp | undefined>;
	/** The draft source as a gzip tar archive, with the version it is based on. */
	exportDraft(appId: string): Promise<{ baseVersionId: string | null; archive: Buffer }>;
	commit(
		appId: string,
		baseVersionId: string | null,
		archive: Buffer,
		label: string | null,
	): Promise<AppBuildResponse>;
	/** The bindings of the draft version, with the TypeScript declarations that describe them. */
	getBindings(appId: string): Promise<AppBindingsResponse & { types: string }>;
	/** Checks that the user can bind the resource, and returns its name. Null when it is missing. */
	describeBinding(binding: AppBinding): Promise<{ name: string } | null>;
	/** Saves the full binding list as a new version on top of `baseVersionId`. */
	setBindings(
		appId: string,
		baseVersionId: string | null,
		bindings: AppBinding[],
	): Promise<AppBindingsResponse & { types: string }>;
	/** The `@n8n/app-sdk` package of this instance as a gzip tar archive. */
	exportSdk(): Promise<Buffer>;
}

// ── Custom MCP servers ──────────────────────────────────────────────────────

/**
 * One server of a project. Without `projectId`, the adapter uses the project of the
 * conversation, or else the personal project of the user.
 */
export interface CustomMcpServerRef {
	serverId: string;
	projectId?: string;
}

export interface CustomMcpServerCandidateQuery {
	/** Only workflows whose name or description contains this text, in any case. */
	query?: string;
	limit: number;
	includeUnusable?: boolean;
}

export interface CustomMcpServerCandidatePage {
	candidates: McpServerToolCandidate[];
	/** Checked workflows that are not in `candidates`, because they cannot be a tool. */
	unusable: number;
	/** `true` when the page stopped at the limit, and at least one more workflow fits. */
	more: boolean;
}

/**
 * The builder actions on custom MCP servers. The adapter calls the same module services as the
 * REST API, with the same project scopes, and marks each event with the source "assistant".
 */
export interface InstanceAiCustomMcpServerService {
	/** The servers of one project, or of every project that the user can list. */
	list(projectId?: string): Promise<McpServerResponse[]>;
	/** The server draft, its tools, and the changes since the last publish. */
	get(ref: CustomMcpServerRef): Promise<
		McpServerDetailResponse & {
			serverUrl: string;
			previewUrl: string;
			changeset: McpServerChangeset;
		}
	>;
	/** One server, without its tools. */
	getServer(ref: CustomMcpServerRef): Promise<McpServerResponse>;
	/** One tool with its server. It checks only this tool. */
	getTool(
		ref: CustomMcpServerRef,
		toolId: string,
	): Promise<{
		server: McpServerResponse;
		tool: McpServerToolResponse;
		toolDraftsAvailable: boolean;
	}>;
	/** The names of these workflows of the project, for an approval card. */
	workflowNames(
		ref: CustomMcpServerRef,
		workflowIds: string[],
	): Promise<Array<{ workflowId: string; name: string }>>;
	/**
	 * Throws when the user cannot make this change in the project, or when a conversation bound
	 * to a project writes to another project. The tool calls it before it shows a card.
	 */
	assertCanWrite(
		projectId: string | undefined,
		change: 'create' | 'update' | 'delete' | 'publish',
	): Promise<void>;
	publish(ref: CustomMcpServerRef, version: PublishMcpServerDto): Promise<McpServerResponse>;
	unpublish(ref: CustomMcpServerRef): Promise<McpServerResponse>;
	revert(ref: CustomMcpServerRef, draftVersionId: string): Promise<McpServerResponse>;
	create(input: {
		projectId?: string;
		name: string;
		/** Without a slug, the adapter makes one from the name. */
		slug?: string;
		description?: string;
	}): Promise<McpServerResponse>;
	update(ref: CustomMcpServerRef, changes: UpdateMcpServerDto): Promise<McpServerResponse>;
	delete(ref: CustomMcpServerRef): Promise<void>;
	/**
	 * The first workflows of the project in name order, up to `limit`. Without
	 * `includeUnusable`, only the workflows that can be a tool.
	 */
	listToolCandidates(
		ref: CustomMcpServerRef,
		options: CustomMcpServerCandidateQuery,
	): Promise<CustomMcpServerCandidatePage>;
	addTools(ref: CustomMcpServerRef, workflowIds: string[]): Promise<McpServerToolResponse[]>;
	listAgentCandidates(ref: CustomMcpServerRef): Promise<McpServerAgentToolCandidate[]>;
	addAgentTool(ref: CustomMcpServerRef, agentId: string): Promise<McpServerToolResponse>;
	checkNodeTool(ref: CustomMcpServerRef, node: McpServerNodeTool): Promise<void>;
	addNodeTool(ref: CustomMcpServerRef, node: McpServerNodeTool): Promise<McpServerToolResponse>;
	/** One tool with its stored node when it is a node tool. */
	getToolDetail(ref: CustomMcpServerRef, toolId: string): Promise<McpServerToolDetailResponse>;
	updateNodeTool(
		ref: CustomMcpServerRef,
		toolId: string,
		node: McpServerNodeTool,
	): Promise<McpServerToolResponse>;
	updateTool(
		ref: CustomMcpServerRef,
		toolId: string,
		changes: UpdateMcpServerToolDto,
	): Promise<McpServerToolResponse>;
	/** "Generate": an AI draft of one field, or of both fields without `field`. */
	generateTool(
		ref: CustomMcpServerRef,
		toolId: string,
		field?: McpServerToolDraftField,
	): Promise<McpServerToolDraftResponse>;
	/** Removes a tool or a skill. */
	removeTool(ref: CustomMcpServerRef, toolId: string): Promise<void>;
	/** The skills of the project and the instance skills, in name order, at most 100. */
	listSkillCandidates(
		ref: CustomMcpServerRef,
		options: { query?: string },
	): Promise<McpServerSkillCandidatesResponse>;
	/** The names of these skills, for an approval card. Unknown IDs are left out. */
	skillNames(
		ref: CustomMcpServerRef,
		skillIds: string[],
	): Promise<Array<{ skillId: string; name: string }>>;
	addSkills(ref: CustomMcpServerRef, skillIds: string[]): Promise<McpServerToolResponse[]>;
}

// ── Evaluation configs (config-based evals) ──────────────────────────────────

/** Preset LLM-judge metrics supported by config-based evals — mirrors
 *  `llmJudgeMetricPresetSchema` in `@n8n/api-types`. */
export type EvaluationConfigMetricPreset = 'correctness' | 'helpfulness';

/** A single LLM-judge metric on a config-based eval. `actualAnswer`/`userQuery`/
 *  `expectedAnswer` are n8n expressions resolved against the eval run. */
export interface EvaluationConfigMetricInput {
	name: string;
	preset: EvaluationConfigMetricPreset;
	/** LLM-judge chat-model node type. Optional: when omitted it is derived from
	 *  the credential (each credential type maps to exactly one provider). */
	provider?: string;
	credentialId: string;
	model: string;
	outputType: 'numeric' | 'boolean';
	actualAnswer: string;
	userQuery?: string;
	expectedAnswer?: string;
	prompt?: string;
}

/** Payload for creating/updating a config-based eval. The dataset is a Data
 *  Table the caller already created (via the change_data_tables tool). */
export interface UpsertEvaluationConfigInput {
	name: string;
	startNodeName: string;
	endNodeName: string;
	dataTableId: string;
	metrics: EvaluationConfigMetricInput[];
}

/** A config-based eval as surfaced to the agent. Metrics are reduced to
 *  identity only — use {@link EvaluationConfigDetail} when the metric bodies
 *  (expressions, judge model, prompt) are needed. */
export interface EvaluationConfigSummary {
	id: string;
	workflowId: string;
	name: string;
	status: 'valid' | 'invalid';
	invalidReason: string | null;
	startNodeName: string;
	endNodeName: string;
	metrics: Array<{ id: string; name: string; type: string }>;
	datasetSource: string;
	dataTableId?: string;
}

/** A config-based eval with its full metric bodies (expressions, judge model,
 *  prompt) — what the summary omits. Returned by `describe` so the agent can
 *  read a config before an `update` replaces it wholesale. */
export interface EvaluationConfigDetail extends Omit<EvaluationConfigSummary, 'metrics'> {
	metrics: EvaluationMetric[];
}

/** Create/read/update config-based evaluations attached to a workflow via the
 *  evaluation-config API (distinct from on-canvas eval nodes). */
export interface InstanceAiEvaluationConfigService {
	list(workflowId: string): Promise<EvaluationConfigSummary[]>;
	get(workflowId: string, configId: string): Promise<EvaluationConfigSummary | null>;
	/** Full-detail read: metric bodies included. */
	describe(workflowId: string, configId: string): Promise<EvaluationConfigDetail | null>;
	create(workflowId: string, input: UpsertEvaluationConfigInput): Promise<EvaluationConfigSummary>;
	update(
		workflowId: string,
		configId: string,
		input: UpsertEvaluationConfigInput,
	): Promise<EvaluationConfigSummary>;
	delete(workflowId: string, configId: string): Promise<void>;
}

// ── Web Research ────────────────────────────────────────────────────────────

export interface FetchedPage {
	url: string;
	finalUrl: string;
	title: string;
	content: string;
	truncated: boolean;
	contentLength: number;
	safetyFlags?: {
		jsRenderingSuspected?: boolean;
		loginRequired?: boolean;
	};
}

export interface WebSearchResult {
	title: string;
	url: string;
	snippet: string;
	publishedDate?: string;
}

export interface WebSearchResponse {
	query: string;
	results: WebSearchResult[];
}

export interface InstanceAiWebResearchService {
	/** Search the web. Only available when a search API key is configured. */
	search?(
		query: string,
		options?: {
			maxResults?: number;
			includeDomains?: string[];
			excludeDomains?: string[];
			/** When aborted, in-flight search requests should stop promptly. */
			abortSignal?: AbortSignal;
		},
	): Promise<WebSearchResponse>;

	/** Fetch the full extracted page. The research tool slices it for the model. */
	fetchUrl(
		url: string,
		options?: {
			maxResponseBytes?: number;
			timeoutMs?: number;
			/** When aborted, in-flight page fetches should stop promptly. */
			abortSignal?: AbortSignal;
			/**
			 * Called before following each redirect hop and on cache hits with a
			 * cross-host `finalUrl`. Throw to abort the fetch (the tool will
			 * suspend for HITL approval). Internal — not part of the public API.
			 */
			authorizeUrl?: (url: string) => Promise<void>;
		},
	): Promise<FetchedPage>;
}

// ── Local MCP server ─────────────────────────────────────────────────────────

/**
 * Minimal interface for a connected local MCP server.
 * Implemented by the Browser Use server in the CLI module.
 */
export interface LocalMcpServer {
	getAvailableTools(): McpTool[];
	/** Return tools that belong to the given category (based on annotations.category). */
	getToolsByCategory(category: string): McpTool[];
	callTool(
		req: McpToolCallRequest,
		options?: { abortSignal?: AbortSignal },
	): Promise<McpToolCallResult>;
}

// ── Workspace shapes ────────────────────────────────────────────────────────

export interface ProjectSummary {
	id: string;
	name: string;
	type: 'personal' | 'team';
}

export interface FolderSummary {
	id: string;
	name: string;
	parentFolderId: string | null;
}

// ── Workspace service ───────────────────────────────────────────────────────

export interface InstanceAiWorkspaceService {
	// Projects
	getProject?(projectId: string): Promise<ProjectSummary | null>;
	listProjects(): Promise<ProjectSummary[]>;

	// Folders (licensed: feat:folders)
	listFolders?(projectId: string): Promise<FolderSummary[]>;
	createFolder?(name: string, projectId: string, parentFolderId?: string): Promise<FolderSummary>;
	deleteFolder?(folderId: string, projectId: string, transferToFolderId?: string): Promise<void>;

	// Workflow organization (moveWorkflowToFolder requires feat:folders)
	moveWorkflowToFolder?(workflowId: string, folderId: string): Promise<void>;
	tagWorkflow(workflowId: string, tagNames: string[]): Promise<string[]>;

	// Tags
	listTags(): Promise<Array<{ id: string; name: string }>>;
	createTag(name: string): Promise<{ id: string; name: string }>;

	// Execution cleanup
	cleanupTestExecutions(
		workflowId: string,
		options?: { olderThanHours?: number },
	): Promise<{ deletedCount: number }>;
}

// ── Workflow template service ────────────────────────────────────────────────

export interface InstanceAiWorkflowTemplateService {
	getTemplate(
		templateId: string,
	): Promise<{ available: true; template: Record<string, unknown> } | { available: false }>;
}

// ── Builder delegate ─────────────────────────────────────────────────────────

/** Instance AI run that the builder tools belong to. Used for telemetry. */
export interface BuilderToolsSession {
	threadId: string;
	runId: string;
}

/**
 * The agents-module builder, as the orchestrator uses it. The host (cli)
 * supplies it only when the agents module is active.
 */
export interface InstanceAiBuilderDelegate {
	/**
	 * `options.id` creates the agent under an id the frontend already minted for
	 * its unsaved artifact, so the chat and the editor converge on one agent.
	 * `options.adoptOnCollision` says the caller has proven it may adopt that
	 * agent — set it only for an id this thread's own lifecycle metadata attests
	 * to, so the editor winning the insert (and configuring the row) makes this
	 * call adopt rather than fail. `options.session` names the thread and run
	 * for the creation telemetry.
	 */
	createAgent(
		name: string,
		options?: { id?: string; adoptOnCollision?: boolean; session?: BuilderToolsSession },
	): Promise<{
		agentId: string;
		projectId: string;
		/** The persisted name, which differs from `name` when an existing row was adopted. */
		name?: string;
		/** True when the id collided and an existing row was adopted instead of created. */
		adopted?: boolean;
	}>;
	/**
	 * Builder tools that act on the agent `resolveTargetAgentId` returns. The
	 * resolver runs on each tool call, so the target can change during a run.
	 * A call without a resolved target fails.
	 */
	getBuilderTools(
		resolveTargetAgentId: () => Promise<string | undefined>,
		session: BuilderToolsSession,
	): BuiltTool[];
	/** Runtime skills that the builder tools rely on, such as `agent-builder-config`. */
	getRuntimeSkills(): RuntimeSkill[];
	/** Preview link for the target agent. */
	getBuilderSessionContext(agentId: string): Promise<string>;
	/** Current display name of the agent, or undefined when not found. */
	resolveAgentName(agentId: string): Promise<string | undefined>;
	/** Config + skills for the `agent-snapshot` trace event; `null` when the agent
	 *  has no config yet. Optional: the host supplies this delegate across a
	 *  package boundary, so an unwired host emits no snapshots instead of
	 *  breaking agent building. */
	readAgentArtifact?(agentId: string): Promise<{
		config: AgentJsonConfig;
		skills: Record<string, AgentSkill>;
		configHash: string | null;
	} | null>;
	/** Read-only Publish validation of the agent's draft, for the `agent_verification`
	 *  trace metric. Resolves to `undefined` when the agent does not exist. Optional
	 *  for the same reason as `readAgentArtifact`. */
	validateAgent?(agentId: string): Promise<AgentValidationSummary | undefined>;
	/** Credentials the agent can use without asking the user. Optional for the
	 *  same reason as `readAgentArtifact`: without it, every request shows the card. */
	getCredentialDefaults?(agentId: string): Promise<AgentCredentialDefaults>;
	/** The credentials that the agent can use, of `credentialType` when it is set.
	 *  Agents do not accept every credential that a workflow in the same project
	 *  accepts. Resolvable credentials stay out. Optional for the same
	 *  reason as `readAgentArtifact`: without it, setup uses `credentialService.list`. */
	listAgentCredentials?(
		agentId: string,
		credentialType?: string,
	): Promise<Array<{ id: string; name: string; type: string }>>;
	/** Records a credential card for the agent build telemetry. */
	trackCredentialRequest?(
		agentId: string,
		session: Partial<BuilderToolsSession>,
		request: AgentCredentialRequestEvent,
	): void;
}

export interface AgentCredentialDefaults {
	/** Credentials of the agent's configured chat channels. Tools reuse them. */
	channelCredentialIds: string[];
	/** True when n8n can supply a managed credential, for example for Episodic Memory embeddings. */
	managedCredentialAvailable: boolean;
}

export interface AgentCredentialRequestEvent {
	credentialType: string;
	outcome: 'requested' | 'provided' | 'skipped';
}

export interface AgentValidationSummary {
	valid: boolean;
	/** Distinct validation issue codes, sorted. */
	issueCodes: AgentConfigValidationIssueCode[];
	issueCount: number;
	capabilityCount: number;
}

// ── Browser Use state ───────────────────────────────────────────────────────

export type BrowserUseState =
	/** Not offered to this user, so the + menu has no entry to name. */
	| { status: 'unavailable' }
	/** In the + menu, extension not connected. */
	| { status: 'disconnected' }
	/** Live: the `browser_*` tools are available. */
	| { status: 'connected' };

// ── Conversation history ─────────────────────────────────────────────────────

export const CONVERSATION_HISTORY_MAX_SEARCH_LIMIT = 10;
export const CONVERSATION_HISTORY_MAX_WINDOW_SIDE = 5;

export type ConversationHistoryMatchSource = z.infer<typeof conversationHistoryMatchSourceSchema>;

export type ConversationHistoryExcerpt = z.infer<typeof conversationHistoryExcerptSchema>;

export type ConversationHistorySearchHit = z.infer<typeof conversationHistorySearchHitSchema>;

export type ConversationHistorySearchResult = z.infer<typeof conversationHistorySearchResultSchema>;

export type ConversationHistoryMessage = z.infer<typeof conversationHistoryMessageSchema>;

export type ConversationHistoryMessagesResult = z.infer<
	typeof conversationHistoryMessagesResultSchema
>;

/** Read-only recall over past conversations, pre-bound by the host to one
 *  user, project and current thread. */
export interface InstanceAiConversationHistoryReader {
	search(params: { query?: string; limit?: number }): Promise<ConversationHistorySearchResult>;
	getMessages(params: {
		threadId: string;
		aroundMessageId?: string;
		before?: number;
		after?: number;
	}): Promise<ConversationHistoryMessagesResult>;
}

// ── Agent sessions ──────────────────────────────────────────────────────────

export const AGENT_SESSION_MAX_LIST_LIMIT = 50;

export interface AgentSessionSummary {
	threadId: string;
	agentId: string;
	agentName: string;
	title: string;
	sessionNumber: number;
	createdAt: string;
	updatedAt: string;
	status: AgentSessionStatus | null;
	origin: string | null;
	failureCount: number;
	totalPromptTokens: number;
	totalCompletionTokens: number;
	totalDuration: number;
}

type WithResolvedAgentId<T> = T extends { agentId?: string }
	? Omit<T, 'agentId'> & { agentId: string }
	: T;

export type AgentContextLookup = WithResolvedAgentId<AgentContextInput>;

/** Agent archive operations bound to one user and project. */
export interface InstanceAiAgentArchiveService {
	preview(agentId: string): Promise<{ name: string }>;
	archive(agentId: string): Promise<{ name: string }>;
}

/** Read-only Agent context. The host binds this reader to one user and project. */
export interface InstanceAiAgentContextReader {
	lookup(input: AgentContextLookup): Promise<Record<string, unknown>>;
}

/** A stored file of the thread, as `parse-file` reads it. */
export interface InstanceAiStoredFile {
	fileName: string;
	mimeType: string;
	sizeBytes: number;
	/** Checks that storage still has the bytes, without loading them. */
	hasContent(): Promise<boolean>;
	/** Loads the bytes. Gives `undefined` when storage no longer has them. */
	readContent(): Promise<Buffer | undefined>;
}

/** A conversation file, as the chat shows it. */
export type InstanceAiConversationFile = AgentToolOutputFile;

/** The sandbox files feature of the host: conversation files in and out of the sandbox. */
export interface InstanceAiSandboxFiles {
	/** Most bytes that one `import-files` call copies, for all files together. */
	maxImportBytes: number;
	/**
	 * Copy conversation files into `inputs/` of the sandbox. Each key is a path
	 * relative to `inputs/`, each value a fileId. The host checks every file,
	 * path and the cap before the first write. Throws when a check or the copy
	 * fails. The message is for the model, and for a failed copy it names the
	 * files that were copied before it.
	 */
	importFiles(
		files: Record<string, string>,
		abortSignal?: AbortSignal,
	): Promise<InstanceAiImportedFile[]>;
	/**
	 * Store one file of `outputs/` as a conversation file, or give the stored
	 * file when its name and bytes did not change. `path` is relative to `outputs/`.
	 * Throws when the file is missing or over a storage cap. The message is for the model.
	 */
	storeOutput(path: string, abortSignal?: AbortSignal): Promise<InstanceAiConversationFile>;
}

/** A conversation file that the host copied into the sandbox. */
export type InstanceAiImportedFile = AgentToolOutputFile & {
	/** Path relative to the workspace root, e.g. `inputs/sales.csv`. */
	path: string;
};

/** A file in the list of the thread's files. */
export interface InstanceAiListedFile extends InstanceAiConversationFile {
	/**
	 * `upload`: the user attached it. `sandbox`: it came from `outputs/` of the
	 * sandbox. `workflow`: a workflow run returned it.
	 */
	origin: 'upload' | 'sandbox' | 'workflow';
	/** ISO date and time when n8n stored the file. */
	createdAt: string;
}

export interface InstanceAiStoredFileReader {
	/** Gives `undefined` when the thread has no such file. */
	read(fileId: string): Promise<InstanceAiStoredFile | undefined>;
	/**
	 * The files of the thread, newest first. `read` finds each listed file.
	 * The host sets it only when the sandbox files feature is on.
	 */
	list?(): Promise<InstanceAiListedFile[]>;
	/**
	 * Whether the model of the turn can see a file of this type. The runtime
	 * attaches only these types to the model input. `view-file` needs it.
	 */
	canView?(mimeType: string): boolean;
	/**
	 * The binary data entry of a file, for the input of a workflow run. It
	 * points to the stored bytes. Gives `undefined` when the thread has no such
	 * file or storage no longer has its bytes. The host sets it only when it
	 * can pass files to workflow runs.
	 */
	readBinary?(fileId: string): Promise<IBinaryData | undefined>;
	/**
	 * Store a binary of a workflow execution as a conversation file. Gives
	 * a skipped file with the reason for a file over a cap or a file that storage
	 * could not take.
	 * The host sets it together with `readBinary`.
	 */
	storeWorkflowFile?: InstanceAiStoreWorkflowFile;
}

/** A file that n8n did not store as a conversation file, with the reason. */
export type InstanceAiSkippedFile = AgentToolSkippedFile;

/** The files that n8n did not store. `files` has a cap; `total` counts all of them. */
export interface InstanceAiSkippedFiles {
	total: number;
	files: InstanceAiSkippedFile[];
}

/** The workflow run that returned a binary. */
export interface InstanceAiWorkflowFileSource {
	workflowId: string;
	/** The stored binaries that the run had read access to without an owner check. */
	grantedBinaryIds?: string[];
}

/**
 * A conversation file for a binary that a workflow run returned. `passedOn`
 * marks a conversation file that the run passed on unchanged: the binary
 * points to the stored bytes of that file, so it is not a new file.
 */
export type InstanceAiStoredWorkflowFile = InstanceAiConversationFile & { passedOn?: true };

/**
 * Stores a binary that a workflow run returned as a conversation file. Gives a
 * skipped file with the reason for a file over a cap, a file that storage
 * could not take, or a binary that the run's workflow does not own and was not
 * granted. With `passedOnOnly`, it only looks up a conversation file that the
 * run passed on unchanged and never stores a new file: it gives `undefined`
 * for any other binary.
 */
export type InstanceAiStoreWorkflowFile = (
	binary: IBinaryData,
	source: InstanceAiWorkflowFileSource,
	options?: { passedOnOnly?: boolean },
) => Promise<InstanceAiStoredWorkflowFile | InstanceAiSkippedFile | undefined>;

// ── Context bundle ───────────────────────────────────────────────────────────

/**
 * An artifact that a tool created, changed or read. Tools pass the name when they
 * know it. `change` tells what the tool did to the artifact, and the host counts
 * it as Assistant usage. Leave it out when the tool only read the artifact.
 */
export type InstanceAiChangedArtifact = Pick<
	InstanceAiThreadArtifact,
	'type' | 'id' | 'name' | 'projectId'
> & { change?: 'created' | 'modified' };

/** The workflow engine setup of the instance. */
export interface InstanceAiEngineSetup {
	/** True when the `engine-v2` module is active, so the instance can run workflows on engine v2. */
	engineV2Available: boolean;
	/** The engine that a new workflow gets when it is saved without `settings.engineType`. */
	newWorkflowEngine: WorkflowEngineType;
}

export interface InstanceAiContext {
	userId: string;
	/**
	 * Trace handle for the current agent run, threaded in from the orchestration
	 * context. Lets domain tools (e.g. workflow_builder_build_workflow) emit explicit child runs
	 * that land on the active trace. Absent outside a traced run.
	 */
	tracing?: InstanceAiTraceContext;
	projectId?: string;
	/**
	 * Per-run folder-exploration gate, resolved by the host before the context
	 * is built. When true, `list_workflows` advertises folder fields
	 * and rows carry `folder`. Absent or false keeps the pre-feature shape.
	 */
	folderExplorationEnabled?: boolean;
	/**
	 * Per-run gate of the node version change list, resolved by the host from the node version
	 * picker flag. When true, a save that changes a node version returns the list. Absent or
	 * false keeps the save result without it.
	 */
	nodeVersionChangesEnabled?: boolean;
	/**
	 * True when the chat of the run shows the node version change list under the save step.
	 * Only then does the save result tell the model not to repeat the list.
	 */
	nodeVersionChangesShownInChat?: boolean;
	/** True while the thread runs the host-seeded onboarding flow. Presence gates `leave-onboarding`. */
	onboardingThread?: boolean;
	/**
	 * Host-resolved main model for the current run (proxy-managed on cloud).
	 * Domain tools use it for helper calls when no utility model is set.
	 */
	modelId?: ModelConfig;
	/**
	 * Host-resolved utility model: the configured or default small model on the
	 * main model's provider. The verification helpers (destructiveness
	 * classification, simulation fixtures) run on it. Absent →
	 * utility calls use `modelId`.
	 */
	utilityModelId?: ModelConfig;
	/** Transport for those utility LLM calls. It carries run labels when request labels are enabled. */
	modelFetch?: FetchFn;
	/** Unlabeled transport for non-LLM utility fetches such as the models.dev catalog. */
	catalogFetch?: FetchFn;
	/** Bills the token usage of one helper LLM call. Best effort: it never throws. */
	onHelperUsage?: HelperUsageHook;
	workflowService: InstanceAiWorkflowService;
	executionService: InstanceAiExecutionService;
	credentialService: InstanceAiCredentialService;
	nodeService: InstanceAiNodeService;
	dataTableService: InstanceAiDataTableService;
	/** Optional — present when the host wires config-based eval support. */
	evaluationConfigService?: InstanceAiEvaluationConfigService;
	/** Optional — present when the host allows MCP registry discovery for this
	 *  user. Presence gates the `mcp-servers` tool. */
	mcpService?: InstanceAiMcpService;
	/** Optional — presence gates the `execute_node` tool. */
	executeNodeService?: InstanceAiExecuteNodeService;
	/** Optional — wired by the host when the run has a bound project. Presence
	 *  gates the `conversation-history` tool (orchestrator only). */
	conversationHistoryService?: InstanceAiConversationHistoryReader;
	/** Present when the user can read Agents in the bound project. */
	agentContextService?: InstanceAiAgentContextReader;
	/** Present when the user can archive Agents in the bound project. */
	agentArchiveService?: InstanceAiAgentArchiveService;
	/** Present only when the instance-context reader is enabled; its absence hides the tool. */
	activityService?: InstanceAiActivityService;
	/** Present only when saved preferences are enabled for this user; its
	 *  absence hides the `save_user_preference` tool. */
	aiPreferenceService?: InstanceAiPreferenceService;
	/** Present when the host can record agent feedback; its absence hides `send_feedback`. */
	agentFeedbackService?: InstanceAiAgentFeedbackService;
	skillService?: InstanceAiSkillService;
	appService?: InstanceAiAppService;
	/** Present when custom MCP servers are on for the user; its absence hides the tool. */
	customMcpServerService?: InstanceAiCustomMcpServerService;
	/** Per-run inventory behind `mcp-servers`' `connected` action. Captured when the
	 *  agent is built, which is also when its MCP tools are attached, so it always
	 *  matches what this agent can actually call. */
	connectedMcpServices?: ConnectedMcpService[];
	/** The n8n Agent that the builder tools change. `agent_builder_select_agent` sets it. */
	agentBuilderTarget?: { agentId: string; projectId: string; name?: string; ref?: string };
	/** Agent builder tools and helpers. Present only when the agents module is active. */
	builderDelegate?: InstanceAiBuilderDelegate;
	/**
	 * The agent-preview session referenced by this thread, bound when a user sends
	 * a preview session to Instance AI (and rehydrated from thread metadata on
	 * follow-up turns). Presence gates the `get-session` tool.
	 */
	agentPreviewSession?: { agentId: string; threadId: string; executionId?: string };

	resolvePreviewSession?: (ref: {
		agentId: string;
		threadId: string;
		executionId?: string;
	}) => Promise<{ title: string; sessionNumber: number; transcript: string } | null>;
	webResearchService?: InstanceAiWebResearchService;
	/** The administrator selected native search for this turn's model. */
	nativeWebSearch?: boolean;
	workspaceService?: InstanceAiWorkspaceService;
	workflowTemplateService: InstanceAiWorkflowTemplateService;
	/**
	 * Connected local MCP server (the Browser Use session). When set, dynamic tools are created from its advertised capabilities.
	 */
	localMcpServer?: LocalMcpServer;
	/** Browser Use state — drives system prompt guidance. */
	browserUseState?: BrowserUseState;
	/** Per-action HITL permission overrides. When absent, tools default to requiring approval. */
	permissions?: InstanceAiPermissions;
	/**
	 * Auto mode: reviews an approval before its card shows, and runs the action
	 * when the review approves it. Absent means Manual mode.
	 */
	approvalReviewer?: InstanceAiApprovalReviewer;
	/** The approval mode of this run. Absent for a run that is not a chat turn. */
	approvalMode?: InstanceAiApprovalMode;
	/**
	 * When true, a user's MCP tool permissions can only make the admin's
	 * permissions stricter. Otherwise they replace them.
	 */
	enforceAdminMcpPermissions?: boolean;
	/** Thread-level "always allow" grants the user has approved (keys like `executions:run`).
	 *  Loaded per run from persisted thread state so a grant survives reload/navigation and
	 *  is visible across mains. Tools consult this to skip HITL for already-granted actions. */
	sessionApprovedToolKeys?: ReadonlySet<string>;
	/** Persist a thread-level "always allow" grant for the given key. Invoked by a tool when it
	 *  resumes from a `scope: 'session'` approval. No-op in contexts without persistence. */
	grantSessionToolApproval?: (key: string) => Promise<void>;
	/** Drop a thread-level grant. Only for decisions meant to be reversible inside a thread —
	 *  e.g. a skipped credential setup the user later asks to complete. */
	revokeSessionToolApproval?: (key: string) => Promise<void>;
	/** When true, the instance is in read-only mode (source control branchReadOnly). */
	branchReadOnly?: boolean;
	/** When `false`, callers must avoid surfacing node parameter values (or anything derived from them
	 *  — e.g. raw execution-error text) to the LLM. Defaults to `true` when
	 *  absent so package-only / test contexts behave unchanged. */
	allowSendingParameterValues?: boolean;
	/** Human-readable hints about licensed features that are NOT available on this instance.
	 *  Injected into the system prompt so the agent can explain why certain capabilities are missing. */
	licenseHints?: string[];
	/**
	 * The workflow engine setup of the instance. The host resolves it when it builds the
	 * context. Absent means that new workflows run on engine v1.
	 */
	engineSetup?: InstanceAiEngineSetup;
	/** Domain access tracker for HITL gating of fetch-url and similar tools. */
	domainAccessTracker?: DomainAccessTracker;
	/** Current run ID — used for transient (allow_once) domain approvals. */
	runId?: string;
	/**
	 * Run-scoped outcome tracking for browser-assisted credential setup. The
	 * credentials tool marks an attempt pending when it hands off to the LLM
	 * with `needsBrowserSetup`; the browser tool wrapper reports each
	 * `browser_create_credential` outcome. The host resolves the terminal
	 * success/failure telemetry when the run finishes.
	 */
	browserCredentialSetup?: {
		markPending: (credentialType: string, attemptId?: string) => void;
		markCreated: (credentialType: string) => void;
		markCreateFailed: (credentialType: string, errorCode: string) => void;
	};
	/** Records workflow code snapshots for the run debug buffer (dev tooling). */
	recordWorkflowCodeSnapshot?: (snapshot: WorkflowCodeSnapshotInput) => void;
	/**
	 * Setup panel v2 sink for durable `setup-items` snapshots. Wired by the host
	 * only while the setup panel flag is on, so its presence is the package-side
	 * flag accessor (`isSetupPanelEnabled`). Absent: the suspending setup card
	 * paths stay in effect.
	 */
	setupItemsEmitter?: SetupItemsEmitter;
	/** Shows each compiled workflow on the canvas before the build saves it. Present only while the draft preview gate is on. */
	workflowDraftPublisher?: WorkflowDraftPublisher;
	/**
	 * Setup panel v2: the setup tool announced a workflow's final checklist
	 * instead of suspending, so the host must treat that build's setup as
	 * handled and not route a `<workflow-setup-required>` follow-up for it.
	 * Wired by the host only while the setup panel flag is on.
	 */
	markWorkflowSetupHandled?: (workflowId: string) => Promise<void>;
	/**
	 * Rejects a write target outside the thread's project with the error the
	 * adapter throws on write. Lets tools fail before an approval card or sandbox
	 * work. The adapter still enforces the rule. Absent: no pre-check.
	 */
	assertInThreadProject?: (
		target:
			| { kind: 'workflow'; id: string }
			| { kind: 'credential'; id: string }
			| { kind: 'data-table'; id: string; projectId?: string }
			| { kind: 'project'; id: string },
	) => Promise<void>;
	/**
	 * Called after a tool creates or changes a workflow, data table, or agent,
	 * and after it reads a data table, as the frontend previews those too.
	 * The host shows the artifact's tab also when no browser shows the run.
	 * Never throws.
	 */
	onArtifactChanged?: (artifact: InstanceAiChangedArtifact) => Promise<void>;
	/**
	 * IDs of workflows the agent created during the **current run**. Populated by
	 * workflow_builder_build_workflow on every successful create (via `recordSessionOwnedWorkflow`).
	 * Same-run update HITL bypasses consult this set. Cross-run bypass for
	 * the same thread uses the persisted `workflows:update:<id>` session grant
	 * written at create time — this in-memory set alone does not survive a new run.
	 * Lazily initialized on first create.
	 */
	aiCreatedWorkflowIds?: Set<string>;
	/**
	 * File attachments from the current user message. Runtime-only — not
	 * persisted. The current-message `parse-file` reads them by index.
	 * Workflow (resource) attachments are handled separately by the adapter.
	 */
	currentUserAttachments?: InstanceAiFileAttachment[];
	/**
	 * Reads stored files of the thread by id. When it is set, `parse-file` takes
	 * a `fileId` and is registered on every turn, so the tool list stays stable
	 * and files from earlier messages stay readable.
	 */
	storedFiles?: InstanceAiStoredFileReader;
	/**
	 * Moves conversation files in and out of the sandbox. The host sets it only
	 * when the sandbox files feature is on, so its presence is the gate.
	 */
	sandboxFiles?: InstanceAiSandboxFiles;
	/** Logger for diagnostics from domain tools. */
	logger: Logger;
	/** Optional telemetry sink for domain tools. */
	trackTelemetry?: (eventName: string, properties: Record<string, GenericValue>) => void;
	/** Shared runtime workspace for workflow source files and other sandbox-backed artifacts. */
	workspace?: Workspace;
	/** Absolute sandbox workspace root (e.g. /home/user/workspace). Lets tools
	 *  accept absolute file paths under the root by normalizing them to
	 *  workspace-relative. */
	workspaceRoot?: string;
	/**
	 * Second root that the tools accept in absolute paths. Older Daytona sandboxes keep their files
	 * there and link `workspaceRoot` to it, so tool output can name either root.
	 */
	fallbackWorkspaceRoot?: string;
	/** Current thread identity, used by workflow source file bindings and other thread-local state. */
	threadId?: string;
	/** Thread memory adapter used for thread-local metadata. */
	threadMemory?: PatchableThreadMemory;
	/** Synchronous node-types provider used by host-side schema validation
	 *  (`validateWorkflow` from `@n8n/workflow-sdk`). Plumbed from the CLI
	 *  adapter; absent in pure-package contexts where no NodeTypes instance
	 *  is reachable. */
	nodeTypesProvider?: INodeTypes;
	/** Node output `__schema__` lookup used to shape simulation fixtures.
	 *  Plumbed from the CLI adapter (`LoadNodesAndCredentials.createOutputSchemaLookup`);
	 *  absent in pure-package contexts — fixture generation then falls back to
	 *  the model's API knowledge. */
	outputSchemaLookup?: OutputSchemaLookup;
	/**
	 * Runtime-only workflow build loop context. The direct `workflow_builder_build_workflow` tool
	 * reports build outcomes here so verification tools can share the same work
	 * item without a detached builder sub-agent.
	 */
	workflowBuildContext?: {
		threadId: string;
		runId: string;
		taskId: string;
		workItemId: string;
		workflowTaskService?: WorkflowTaskService;
		onBuildOutcome?: (outcome: WorkflowBuildOutcome) => void | Promise<void>;
	};
}

// ── Setup panel v2 ───────────────────────────────────────────────────────────

/**
 * Publishes `setup-items` snapshots for a workflow. Full-snapshot semantics:
 * every emission replaces the previous list for its workflowId, so callers
 * hand over the complete current list, never a delta.
 */
export interface SetupItemsEmitter {
	/** Replace the workflow's snapshot. Returns false when nothing changed (no event published). */
	emit(workflowId: string, items: InstanceAiSetupItem[]): boolean;
	/** Publish the final checklist and confirm persistence before setup routing ends. */
	announce(workflowId: string, items: InstanceAiSetupItem[]): Promise<void>;
	/**
	 * Upsert items (by id) into the workflow's last snapshot and publish the
	 * merged list. For emitters that know only part of the checklist, e.g. a
	 * credential announcement without node context.
	 */
	merge(workflowId: string, items: InstanceAiSetupItem[]): boolean;
	/**
	 * The workflow of the most recent emission this run, i.e. the latest saved
	 * artifact — the workflow the panel follows. Undefined before the first save.
	 */
	lastWorkflowId(): string | undefined;
	/** Workflows with a known snapshot, most recently announced last. */
	workflowIds(): string[];
}

// ── Task storage ─────────────────────────────────────────────────────────────

export interface TaskStorage {
	get(threadId: string): Promise<TaskList | null>;
	save(threadId: string, tasks: TaskList): Promise<void>;
}

// ── MCP ──────────────────────────────────────────────────────────────────────

export interface McpServerConfig {
	name: string;
	url?: string;
	transport?: 'sse' | 'streamableHttp';
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	toolPermissions?: McpToolPermissions;
	fetch?: typeof fetch;
	/**
	 * Optional cache discriminator used by `McpClientManager` when a server's
	 * connection behavior depends on runtime context (for example, per-user auth
	 * in a custom `fetch` implementation).
	 */
	cacheKey?: string;
	metadata?: {
		/** ID of an Instance AI MCP registry connection. */
		connectionId?: string;
		/** Registry slug for Instance AI MCP registry servers. */
		serverSlug?: string;
		/** User who owns the registry MCP connection. */
		userId?: string;
	};
}

// ── Helper model usage ───────────────────────────────────────────────────────

/** Token usage of one helper LLM call, such as the destructiveness classifier. */
export interface HelperModelUsageReport {
	/** Helper name, for example `verification-simulation-fixtures`. */
	helper: string;
	/** Catalog model id the host prices the call by, for example `anthropic/claude-haiku-5-5`. */
	model: string;
	usage: TokenUsage;
	/** Unique for each call, so hosts can build idempotent billing keys. */
	reportId: string;
}

/** Bills the token usage of one helper LLM call. Best effort: it never throws. */
export type HelperUsageHook = (report: HelperModelUsageReport) => Promise<void>;

// ── Memory ───────────────────────────────────────────────────────────────────

export interface InstanceAiMemoryConfig {
	/** Thread TTL in days. Threads older than this are auto-expired on cleanup. 0 = no expiration. */
	threadTtlDays?: number;
	observationalMemory?: {
		observerThresholdTokens: number;
		/** Fixed Reflector threshold. When unset, the SDK uses a share of the memory window. */
		reflectorThresholdTokens?: number;
		/** Run the Observer inside a turn. Default `true`; `false` limits it to the post-turn path. */
		midRunObservation?: boolean;
		/** Memory policy options, passed through to the agents SDK. Unset options use the SDK defaults. */
		policy?: Pick<
			ObservationalMemoryConfig,
			| 'windowShares'
			| 'logPlacement'
			| 'failurePolicy'
			| 'maxObserverBatchesAfterTurn'
			| 'reflectionMode'
			| 'historyRecall'
		>;
		/** Model for the Observer and Reflector. Defaults to the agent's model. */
		model?: ModelConfig;
		/** Called with token usage after each observer/reflector LLM call, so the host can meter it. */
		onTaskUsage?: (report: MemoryTaskUsageReport) => void | Promise<void>;
	};
	/**
	 * Generate a title for a thread that has none. The title call runs beside the
	 * first turn, and the run does not wait for it. The runtime reports the usage
	 * of the title call through `onSideCallUsage`.
	 */
	titleGeneration?: {
		/** Model for the title call. Defaults to the agent's model. */
		model?: ModelConfig;
	};
}

// ── Model configuration ─────────────────────────────────────────────────────

type NativeLanguageModelConfig = Extract<NativeModelConfig, { specificationVersion: string }>;

/** OpenAI-compatible or api-key-only endpoint. An empty `url` keeps the provider default. */
export type EndpointModelConfig = {
	kind: 'endpoint';
	id: `${string}/${string}`;
	url: string;
	apiKey?: string;
	headers?: Record<string, string>;
	/** Signs each request in the transport, for a login that `apiKey` and `headers` cannot express. */
	wrapFetch?: (fetch: FetchFn) => FetchFn;
	supportsStructuredOutputs?: boolean;
	/** Pins the API of an `openai/` model on a custom URL. Unset lets the endpoint decide. */
	apiStyle?: 'responses' | 'chat';
	/** A pinned /responses route gets full items, because a custom endpoint may store none. */
	statelessResponses?: boolean;
};

/** Direct Google Vertex Claude (Anthropic Messages via `:rawPredict`). */
export type VertexAnthropicModelConfig = {
	kind: 'vertex-anthropic';
	id: `google-vertex-anthropic/${string}`;
	project: string;
	location: string;
	googleCredentials?: string;
};

/** Direct Google Vertex model (Gemini, Claude, Mistral, xAI, and Vertex MaaS). */
export type GoogleVertexModelConfig = { kind: 'google-vertex' } & Omit<
	Extract<NativeModelConfig, { id: `google-vertex/${string}` }>,
	'sdk'
>;

/** Amazon Bedrock. Exactly one of the static keys or `credentialProvider` is set. */
export type AwsBedrockModelConfig = { kind: 'aws-bedrock' } & Extract<
	NativeModelConfig,
	{ id: `aws-bedrock/${string}` }
>;

/** A Microsoft Foundry deployment. A Claude deployment has an `anthropic/` prefix in the id. */
export type AzureOpenAiModelConfig = { kind: 'azure-openai' } & Extract<
	NativeModelConfig,
	{ id: `azure-openai/${string}` }
>;

/** Model identifier: plain string for built-in providers, object for OpenAI-compatible endpoints,
 *  Google Vertex models, Amazon Bedrock, Microsoft Foundry, or a pre-built LanguageModel instance (e.g. from @ai-sdk/anthropic with a custom baseURL).
 *
 *  Object configs carry a `kind` tag, so code never infers the variant from its fields.
 *  The LanguageModel variant exists for proxy routes that need a provider-native transport. */
export type ModelConfig =
	| string
	| EndpointModelConfig
	| VertexAnthropicModelConfig
	| GoogleVertexModelConfig
	| AwsBedrockModelConfig
	| AzureOpenAiModelConfig
	| NativeLanguageModelConfig;

/** Configuration for routing requests through an AI service proxy (LangSmith tracing, Brave Search, etc.). */
export interface ServiceProxyConfig {
	/** Proxy endpoint, e.g. '{baseUrl}/langsmith' or '{baseUrl}/brave-search' */
	apiUrl: string;
	/**
	 * Returns fresh auth headers for proxied requests.
	 *
	 * Called on each outbound request so that short-lived proxy tokens are
	 * transparently refreshed during long-running agent turns.
	 */
	getAuthHeaders: () => Promise<Record<string, string>>;
	/** Tags added to every span exported through the LangSmith proxy. Other proxies ignore them. */
	traceTags?: string[];
}

// ── LangSmith tracing ────────────────────────────────────────────────────────

export interface InstanceAiTraceRun {
	id: string;
	name: string;
	runType: string;
	projectName: string;
	startTime: number;
	endTime?: number;
	traceId: string;
	otelTraceId?: string;
	otelSpanId?: string;
	dottedOrder: string;
	executionOrder: number;
	childExecutionOrder: number;
	parentRunId?: string;
	tags?: string[];
	metadata?: Record<string, unknown>;
	inputs?: Record<string, unknown>;
	outputs?: Record<string, unknown>;
	error?: string;
}

export interface InstanceAiTraceRunInit {
	name: string;
	canonicalName?: string;
	runType?: string;
	tags?: string[];
	metadata?: Record<string, unknown>;
	inputs?: unknown;
}

export interface InstanceAiTraceRunFinishOptions {
	outputs?: unknown;
	/** Skip structural sanitization for `outputs` — for pre-bounded machine payloads
	 *  whose consumer needs lossless structure. Export-time scrubbing still applies. */
	rawOutputs?: boolean;
	metadata?: Record<string, unknown>;
	error?: string;
}

export interface InstanceAiToolTraceOptions {
	agentRole?: string;
	tags?: string[];
	metadata?: Record<string, unknown>;
}

export type TraceReplayMode = 'record' | 'replay' | 'off';

export interface InstanceAiTelemetryOptions {
	agentRole: string;
	functionId?: string;
	executionMode?: 'foreground' | 'background' | 'background_subagent' | 'resume' | 'internal';
	metadata?: Record<string, AttributeValue | undefined>;
}

export interface InstanceAiTraceContext {
	projectName: string;
	traceKind:
		| 'message_turn'
		| 'orchestrator_resume'
		| 'background_subagent'
		| 'detached_subagent'
		| 'internal_operation';
	proxyConfig?: ServiceProxyConfig;
	rootRun: InstanceAiTraceRun;
	actorRun: InstanceAiTraceRun;
	/** Compatibility alias for existing foreground-trace call sites. */
	messageRun: InstanceAiTraceRun;
	/** Compatibility alias for existing foreground-trace call sites. */
	orchestratorRun: InstanceAiTraceRun;
	startChildRun: (
		parentRun: InstanceAiTraceRun,
		options: InstanceAiTraceRunInit,
	) => Promise<InstanceAiTraceRun>;
	/** False once the turn's trace runtime is shut down — runs created through a
	 *  stale handle (e.g. a tool resumed in a later turn) export nothing. */
	isLive?: () => boolean;
	withRunTree: <T>(run: InstanceAiTraceRun, fn: () => Promise<T>) => Promise<T>;
	withActiveSpan: <T>(run: InstanceAiTraceRun, fn: () => Promise<T>) => Promise<T>;
	toHeaders: (run: InstanceAiTraceRun) => Record<string, string>;
	finishRun: (run: InstanceAiTraceRun, options?: InstanceAiTraceRunFinishOptions) => Promise<void>;
	failRun: (
		run: InstanceAiTraceRun,
		error: unknown,
		metadata?: Record<string, unknown>,
	) => Promise<void>;
	wrapTools: (
		tools: InstanceAiToolRegistry,
		options?: InstanceAiToolTraceOptions,
	) => InstanceAiToolRegistry;
	getTelemetry?: (options: InstanceAiTelemetryOptions) => Telemetry | BuiltTelemetry;
	/**
	 * Forward an observational-memory task lifecycle event so its LLM span can
	 * outlive root-trace finalization. A `queued` event retains the trace's
	 * telemetry provider; the matching `completed`/`failed`/`skipped` event
	 * releases it. Wire this to `Agent.memoryTaskObserver()` / `CreateInstanceAgentOptions.onMemoryTaskEvent`
	 * for any agent (main or sub-agent) whose spans should join this trace.
	 */
	onMemoryTaskEvent?: (event: ScopedMemoryTaskEvent) => void;
	/**
	 * Keep the trace open until a background operation settles, so its spans
	 * finish normally when it outlives the root run.
	 */
	keepOpenUntilSettled?: (operation: Promise<unknown>) => void;
	/** Trace replay mode: 'record' captures tool I/O, 'replay' remaps IDs, 'off' disables. */
	replayMode: TraceReplayMode;
	/** Shared ID remapper instance — available in 'replay' mode. */
	idRemapper?: IdRemapper;
	/** Trace index for cursor-based replay — available in 'replay' mode. */
	traceIndex?: TraceIndex;
	/** Trace writer for recording — available in 'record' mode. */
	traceWriter?: TraceWriter;
}

// ── Background task spawning ─────────────────────────────────────────────────

/** Structured result from a background task. The `text` field is the human-readable
 *  summary; `outcome` carries an optional typed payload consumed by the workflow
 *  loop controller. */
export interface BackgroundTaskResult {
	text: string;
	outcome?: Record<string, unknown>;
}

export interface WorkflowTaskService {
	reportBuildOutcome(outcome: WorkflowBuildOutcome): Promise<WorkflowLoopAction>;
	reportVerificationVerdict(verdict: VerificationResult): Promise<WorkflowLoopAction>;
	getBuildOutcome(workItemId: string): Promise<WorkflowBuildOutcome | undefined>;
	getLatestBuildOutcomeForWorkflow(workflowId: string): Promise<WorkflowBuildOutcome | undefined>;
	/** Version of the newest build of the workflow in this thread that verification fully proved. */
	getLatestVerifiedVersionId(workflowId: string): Promise<string | undefined>;
	getWorkflowLoopState(workItemId: string): Promise<WorkflowLoopState | undefined>;
	beginVerification(
		outcome: WorkflowBuildOutcome,
		state: WorkflowLoopState,
		runId: string,
	): Promise<boolean>;
	updateBuildOutcome(workItemId: string, update: Partial<WorkflowBuildOutcome>): Promise<void>;
	startVerification(
		workItemId: string,
		triggerNodeName?: string,
	): Promise<WorkflowTriggerVerificationProgress | undefined>;
	/**
	 * `shouldRecord` reads the stored outcome in the same update. When it returns
	 * false, nothing is written and the result is undefined.
	 */
	recordVerification(
		workItemId: string,
		verification: WorkflowVerificationEvidence & { claim: VerificationClaim },
		previousProgress?: WorkflowTriggerVerificationProgress,
		shouldRecord?: (current: WorkflowBuildOutcome) => boolean,
	): Promise<VerificationClaim | undefined>;
}

// ── Orchestration context (plan tools) ──────────────────────────────────────

/** `already-settled`: the task ended before the cancel request. */
export type CancelBackgroundTaskOutcome = 'cancelled' | 'not-found' | 'already-settled';

export interface CancelBackgroundTaskResult {
	outcome: CancelBackgroundTaskOutcome;
	/** Lines of n8n about the logins of a cancelled browser task, for the Assistant to pass on. */
	loginMessages?: string[];
}

export interface OrchestrationContext {
	threadId: string;
	runId: string;
	messageGroupId?: string;
	userId: string;
	projectId?: string;
	/** The selected prompt profile owns its skill and tool exclusions. */
	promptConfiguration?: InstanceAiPromptConfiguration;
	disabledToolNames?: ReadonlySet<string>;
	/** Setup panel v2 flag, mirrored from the domain context's `setupItemsEmitter` presence. */
	setupPanelEnabled?: boolean;
	orchestratorAgentId: string;
	modelId: ModelConfig;
	/** Transport for utility LLM calls (see `InstanceAiContext.modelFetch`). */
	modelFetch?: FetchFn;
	/**
	 * Operator overrides for the model-stream stall deadlines, forwarded to
	 * sub-agent runs so they honor the same limits as the orchestrator.
	 */
	modelStreamStallOptions?: Pick<
		ExecutionOptions,
		'modelStreamIdleTimeoutMs' | 'modelStreamFirstOutputTimeoutMs'
	>;
	eventBus: InstanceAiEventBus;
	logger: Logger;
	trackTelemetry?: (eventName: string, properties: Record<string, GenericValue>) => void;
	/**
	 * Claim AI credits for a sub-agent stream segment. Wired by the host (cli);
	 * absent when billing doesn't apply. Callers await this before returning or
	 * cascading a terminal segment outcome (completed/errored/suspended), so a
	 * result or suspension is never observed while its claim is still in
	 * flight. The host decides whether a billing failure is fatal — it is
	 * expected to catch and log rather than reject, so a billing hiccup never
	 * breaks the builder flow.
	 */
	claimSubAgentUsage?: (
		dedupeId: string,
		usage: BuilderUsageItem[],
		status: TraceStatus,
	) => Promise<void>;
	abortSignal: AbortSignal;
	taskStorage: TaskStorage;
	tracing?: InstanceAiTraceContext;
	/** Local MCP server (Browser Use session) for the browser tools. */
	localMcpServer?: LocalMcpServer;
	/** Validated, approval-wrapped MCP tools available to Agent Builder. */
	mcpTools?: InstanceAiToolRegistry;
	/** Skills that the agent can load. */
	skills?: RuntimeSkillSource;
	/** OAuth2 callback URL for the n8n instance (e.g. http://localhost:5678/rest/oauth2-credential/callback) */
	oauth2CallbackUrl?: string;
	/** Cancel a running background task of this thread by its ID */
	cancelBackgroundTask?: (taskId: string) => Promise<CancelBackgroundTaskResult>;
	/** Start a browser task in the background. Set only when this run can use the cloud browser. */
	startCloudBrowserTask?: StartCloudBrowserTask;
	/** Hand off durable work to follow-up tasks once the current tool result reaches the UI. */
	requestRunHandoff?: (reason: OrchestratorRunHandoffReason) => void;
	/** Shared runtime workspace for the current orchestration context. */
	workspace?: Workspace;
	/** Absolute or host-relative sandbox workspace root for `<workspace_root>` paths in prompts. */
	workspaceRoot?: string;
	/** The sandbox workspace has no outbound network access. */
	sandboxNetworkAccessDisabled?: boolean;
	/** Directories containing node type definition files (.ts) for materializing into sandbox */
	nodeDefinitionDirs?: string[];
	/** The current user message being processed — needed because memory history only
	 *  returns previously-saved messages, so the in-flight message isn't available yet. */
	currentUserMessage?: string;
	/** The domain context — gives sub-agent tools access to n8n services */
	domainContext?: InstanceAiContext;
	/** Send a correction message to a running background task */
	sendCorrectionToTask?: (
		taskId: string,
		correction: string,
	) => 'queued' | 'task-completed' | 'task-not-found';
	/** Mark the current orchestrator run as making progress. */
	touchRun?: () => boolean;
	/** Mark a running background task as making progress. */
	touchBackgroundTask?: (taskId: string) => boolean;
	/** Shared workflow-task state service for build / verify / credential-finalize flows */
	workflowTaskService?: WorkflowTaskService;
	/** IANA time zone for the current user (e.g. "Europe/Helsinki"). Propagated to sub-agents
	 *  so they can resolve "now" consistently with the orchestrator. */
	timeZone?: string;
}

// ── Agent factory options ────────────────────────────────────────────────────

export interface CreateInstanceAgentOptions {
	modelId: ModelConfig;
	context: InstanceAiContext;
	orchestrationContext?: OrchestrationContext;
	mcpServers?: McpServerConfig[];
	/** Owns MCP client connections + tool listing caches; the service passes its singleton in. */
	mcpManager: McpClientManager;
	memoryConfig: InstanceAiMemoryConfig;
	/** Pre-built native Memory instance. When provided, `memoryConfig` controls options only. */
	memory?: BuiltMemory;
	/** Native checkpoint store for HITL/suspend state. */
	checkpointStore?: CheckpointStore;
	/**
	 * Eager-load all orchestrator tools instead of exposing most tools through search/load.
	 * Intended for tests and fallback paths that need the full toolset visible immediately.
	 */
	disableDeferredTools?: boolean;
	/** When false, extended thinking / reasoning is not enabled. Defaults to true. */
	thinkingEnabled?: boolean;
	/** Output token limit of each model call (`N8N_INSTANCE_AI_MAX_OUTPUT_TOKENS`). Zero is automatic. */
	maxOutputTokens?: number;
	onMemoryTaskEvent?: (event: ScopedMemoryTaskEvent) => void;
	/** Transport for the agent's model calls. Sub-agents and memory tasks inherit it. */
	modelFetch?: FetchFn;
	/** Send the `x-n8n-function-id` header on model calls (`N8N_INSTANCE_AI_MODEL_REQUEST_LABELS`). */
	requestLabels?: boolean;
}
