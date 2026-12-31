import { EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, getChildNodes, type IConnections } from 'n8n-workflow';

import type { AgentApproval, AgentIntegrationSettings } from './agent-integration.schema';
import type { AgentJsonConfig } from './agent-json-config.schema';
import type { AgentPersonalisation } from './agent-personalisation';
import type { TestChatSimulator, ToolCallSimulation } from '../schemas/agent-safe-testing.schema';
import type { AgentSkillReference } from './agent-skill.schema';
import type { AgentBackgroundJobSignal } from './background-job';
import { AGENT_DECISION_TRIGGER_NODE_TYPE } from './agent-hitl.schema';
import type { ProviderAttachmentCapabilities } from './provider-capabilities';

export type AgentActor = 'user' | 'builder' | 'mcp';

export type AgentExecutionStatus =
	| 'running'
	| 'success'
	| 'error'
	| 'cancelled'
	| 'interrupted'
	| 'awaiting';

export interface AgentSessionPreviewAccess {
	canContinueInPreview: boolean;
}

export const SUPPORTED_WORKFLOW_TOOL_TRIGGERS = [EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE] as const;

/**
 * Triggers a `workflow`-kind guardrail check may start with: the callable
 * tool trigger, plus the decision trigger — a check reuses the decision
 * request contract. Tools keep the stricter tool list: a decision-trigger
 * workflow cannot be attached as an agent tool.
 */
export const SUPPORTED_GUARDRAIL_CHECK_TRIGGERS = [
	...SUPPORTED_WORKFLOW_TOOL_TRIGGERS,
	AGENT_DECISION_TRIGGER_NODE_TYPE,
] as const;

/** Display name of each supported trigger, keyed by node type so a rename is a one-line change. */
const WORKFLOW_TOOL_TRIGGER_DISPLAY_NAMES: Record<
	(typeof SUPPORTED_WORKFLOW_TOOL_TRIGGERS)[number],
	string
> = {
	[EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE]: 'When Executed by Another Workflow',
};

/** Display name of the trigger a workflow tool has to start with, for backend copy. */
export const WORKFLOW_TOOL_TRIGGER_DISPLAY_NAME =
	WORKFLOW_TOOL_TRIGGER_DISPLAY_NAMES[EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE];

/**
 * Body nodes a workflow tool cannot run. The Wait node is absent by design — the
 * tool hands its suspension off to HITL. The Form node has no such path, needing
 * an interactive browser session mid-execution.
 */
export const INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES = ['n8n-nodes-base.form'] as const;

export const AGENT_WORKFLOW_TRIGGER_TYPE = 'workflow';

/**
 * Why a workflow can't be attached as an agent tool. `null` means compatible.
 *
 * @remarks Computed from `nodes` (type/name/disabled) and `connections`, so it
 * stays pure and shareable between the backend validation service and the
 * frontend picker. Only nodes that can actually execute when the agent
 * invokes the workflow are considered: disabled body nodes are skipped, and
 * when `connections` is available only nodes reachable from the entry-point
 * trigger are checked. The entry point is the first supported trigger in node
 * order, matching the runtime `detectTriggerNode` selection — so with
 * multiple supported triggers the other trigger subgraphs never run and an
 * incompatible node there must not block the workflow. When `connections` is
 * absent the check degrades to scanning every enabled node, which is the
 * strict superset and stays safe. The runtime `validateCompatibility`/
 * `detectTriggerNode` throws still cover edge cases that a pure scan can't
 * (e.g. a trigger that resolves to a supported type only after parameter
 * materialisation), so this is a strict subset of the runtime check — never
 * relax the runtime check based on this.
 */
export type WorkflowToolIncompatibilityReason =
	| { reason: 'incompatible_nodes'; nodeTypes: string[] }
	| { reason: 'no_supported_trigger' };

export function getWorkflowToolIncompatibilityReason(workflow: {
	nodes?: Array<{ type: string; name: string; disabled?: boolean }>;
	connections?: IConnections;
}): WorkflowToolIncompatibilityReason | null {
	return getWorkflowIncompatibilityReason(workflow, SUPPORTED_WORKFLOW_TOOL_TRIGGERS);
}

/**
 * Why a workflow can't run as a `workflow`-kind guardrail check. `null` means
 * compatible. Same rules as the tool check, except the entry point may also
 * be a decision trigger.
 */
export function getGuardrailCheckWorkflowIncompatibilityReason(workflow: {
	nodes?: Array<{ type: string; name: string; disabled?: boolean }>;
	connections?: IConnections;
}): WorkflowToolIncompatibilityReason | null {
	return getWorkflowIncompatibilityReason(workflow, SUPPORTED_GUARDRAIL_CHECK_TRIGGERS);
}

function getWorkflowIncompatibilityReason(
	workflow: {
		nodes?: Array<{ type: string; name: string; disabled?: boolean }>;
		connections?: IConnections;
	},
	entryTriggers: readonly string[],
): WorkflowToolIncompatibilityReason | null {
	const nodes = workflow.nodes ?? [];

	// Entry point the agent invokes — the first supported trigger in node
	// order, matching the runtime `detectTriggerNode` selection. Runtime does
	// not skip disabled triggers, so neither do we; this keeps the picker and
	// the runtime from disagreeing on which subgraph executes.
	const triggerNode = nodes.find((n) => entryTriggers.includes(n.type));

	// Only nodes reachable from the entry-point trigger run when the workflow
	// is invoked as an agent tool. With no trigger (or no connections to
	// traverse) we fall back to every node — the safe superset that keeps
	// `incompatible_nodes` prioritised over `no_supported_trigger`.
	const reachableNames =
		triggerNode && workflow.connections
			? reachableNodesFromTriggers([triggerNode.name], workflow.connections)
			: new Set(nodes.map((n) => n.name));

	// Disabled body nodes never execute, so they can't make the workflow
	// incompatible even when they sit on a reachable branch.
	const incompatibleNodeTypes = nodes
		.filter((n) => !n.disabled && reachableNames.has(n.name))
		.filter((n) =>
			(INCOMPATIBLE_WORKFLOW_TOOL_BODY_NODE_TYPES as readonly string[]).includes(n.type),
		)
		.map((n) => n.type);
	if (incompatibleNodeTypes.length > 0) {
		return { reason: 'incompatible_nodes', nodeTypes: incompatibleNodeTypes };
	}

	if (!triggerNode) return { reason: 'no_supported_trigger' };

	return null;
}

/**
 * All node names reachable from any of `triggerNames` (the triggers included),
 * following every connection type. `getChildNodes` is cycle-safe and returns
 * each descendant once, so one call per trigger and a union is enough.
 */
function reachableNodesFromTriggers(
	triggerNames: string[],
	connections: IConnections,
): Set<string> {
	const reachable = new Set<string>(triggerNames);
	for (const name of triggerNames) {
		for (const child of getChildNodes(connections, name, 'ALL')) {
			reachable.add(child);
		}
	}
	return reachable;
}

export interface ChatIntegrationDescriptor {
	type: string;
	label: string;
	icon: string;
	credentialTypes: string[];
	capabilities?: string[];
	useIntegrationWhen?: string[];
	useNodeToolWhen?: string[];
	/** Agent Builder only: what the user needs and does to connect this channel. */
	setupSteps?: string[];
	/**
	 * Agent Builder only: set when this channel needs a public webhook URL and
	 * this instance does not have one, so the channel would get no messages.
	 */
	webhookUrlWarning?: string;
	/** Actions a user can hold for approval, in the order they should be listed. */
	approvableActions?: ChatIntegrationApprovableAction[];
}

export interface ChatIntegrationApprovableAction {
	name: string;
	/** Pre-selected when a user turns approval on for this channel. */
	sensitive: boolean;
}

/**
 * What one configured channel is doing.
 *
 * - `configured` — set up, but its agent is not published, so it must not run.
 * - `starting`  — should be running; no startup attempt has reported back yet.
 * - `connected` — running.
 * - `error`     — the last startup attempt failed; `errorMessage` says why, and
 *                 it is being retried.
 */
export type AgentChannelRuntimeStatus = 'configured' | 'starting' | 'connected' | 'error';

export interface AgentIntegrationStatusEntry {
	type: string;
	credentialId?: string;
	settings?: AgentIntegrationSettings;
	/** Channel actions that need approval before they run. */
	approval?: AgentApproval;
	/** Authoritative per-channel state; prefer this over the response rollup. */
	status: AgentChannelRuntimeStatus;
	/** Present only when `status` is `error`. */
	errorMessage?: string;
}

/**
 * Who the agent is on a chat platform, for labels such as
 * "Mention @AgentBot in Acme on Slack". Every field is optional: the label
 * falls back to the platform name when the platform does not tell us.
 */
export interface AgentIntegrationAccountResponse {
	/** The name that users mention, without the `@`. */
	botName?: string;
	/** The workspaces or servers where the bot is installed. */
	workspaceNames?: string[];
	/** True when the platform has more workspaces than `workspaceNames` lists. */
	hasMoreWorkspaces?: boolean;
}

export interface AgentIntegrationDraftEntry {
	type: string;
	settings?: AgentIntegrationSettings;
}

export interface AgentIntegrationStatusResponse {
	/**
	 * Rollup across `integrations`, for callers that only need one word:
	 * `disconnected` with none configured, `partial` when the channels disagree.
	 */
	status: 'configured' | 'connected' | 'disconnected' | 'partial' | 'error';
	integrations: AgentIntegrationStatusEntry[];
	/** Channels saved without a credential. Setup forms start from their settings. */
	drafts: AgentIntegrationDraftEntry[];
	n8nChat: { draftEnabled: boolean; publishedEnabled: boolean };
}

export interface AgentDisconnectIntegrationResponse {
	status: 'disconnected';
	warning?: AgentIntegrationDisconnectWarning;
}

export interface AgentIntegrationDisconnectWarning {
	integrationType: string;
	code: string;
	action?: {
		type: 'open_url';
		url: string;
	};
	details?: Record<string, string>;
}

/**
 * The state a connect left the one channel it touched in. Narrower than the
 * status rollup: a successful connect either started the channel or persisted it
 * for a still-unpublished agent, and any other outcome is an error response.
 */
export interface AgentIntegrationConnectResponse {
	status: Extract<AgentChannelRuntimeStatus, 'configured' | 'connected'>;
}

/**
 * WhatsApp needs the user to paste this token by hand into the Meta app's
 * webhook config, unlike other platforms' secrets — so it's exposed here for
 * the setup screen to display next to the webhook URL.
 */
export interface AgentWhatsAppVerifyTokenResponse {
	verifyToken: string;
}

/** The URL of an agent's webhook channel. Callers send `POST` requests to `${url}/responses`. */
export interface AgentWebhookUrlResponse {
	url: string;
}

export interface AgentSkill {
	name: string;
	description: string;
	instructions: string;
	allowedTools?: string[];
	references?: AgentSkillReference[];
}

/**
 * The versions of one attached skill, as the agent builder shows them. Numbers are
 * `skill_version.version`.
 */
export interface AgentSkillVersionInfo {
	/** The version the draft runs: the pinned one, else the latest. */
	draft: number;
	/** The version the published agent runs. Null when the published agent does not use the skill. */
	published: number | null;
	/** The newest saved version of the skill. */
	latest: number;
	/** True when the draft ref is pinned to a version. */
	pinned: boolean;
}

export interface AgentConfigResponse {
	config: AgentJsonConfig;
	configHash: string;
}

export interface AgentConfigMutationResponse extends AgentConfigResponse {
	updatedAt: string;
	versionId: string | null;
}

/** Saved state returned with an Agent creation response. */
export interface AgentCreationState {
	config: AgentJsonConfig | null;
	configHash: string | null;
	adopted: boolean;
}

export interface AgentSkillMutationResponse {
	id: string;
	skill: AgentSkill;
	skillHash: string;
	versionId: string | null;
}

export interface AgentSkillWorkflowAccessResponse {
	outsideProjectWorkflowIds: string[];
}

export interface AgentVersionDto {
	versionId: string;
	schema: AgentJsonConfig | null;
	skills: Record<string, AgentSkill> | null;
	author: string;
}

export const AGENT_MEMORY_ENTRY_SOURCE_KINDS = [
	'slack',
	'linear',
	'discord',
	'telegram',
	'whatsapp',
	'teams',
	'n8n-chat',
	'preview',
	'build',
] as const;

export type AgentMemoryEntrySourceKind = (typeof AGENT_MEMORY_ENTRY_SOURCE_KINDS)[number];

/**
 * Sources the memory list can filter by. `users` covers the n8n users who chatted
 * with the agent, in Preview or in n8n Chat.
 */
export const AGENT_MEMORY_FILTER_SOURCES = [
	'slack',
	'linear',
	'discord',
	'telegram',
	'whatsapp',
	'teams',
	'users',
	'build',
] as const;

export type AgentMemoryFilterSource = (typeof AGENT_MEMORY_FILTER_SOURCES)[number];

/** The kind of source inside an integration that the memory list can filter by. */
export const AGENT_MEMORY_SOURCE_FACETS = ['user', 'channel', 'team'] as const;

export type AgentMemorySourceFacet = (typeof AGENT_MEMORY_SOURCE_FACETS)[number];

/** Where a stored memory came from. Every part except `kind` is dropped when unknown. */
export interface AgentMemoryEntrySourceDto {
	kind: AgentMemoryEntrySourceKind;
	userName?: string;
	/** The requesting user wrote the source message. Only set for n8n chat, preview and build. */
	isViewer?: boolean;
	/** Slack channel name with the leading `#` (e.g. `#general`), or Linear issue identifier (e.g. `ENG-123`). */
	place?: string;
	isDirectMessage?: boolean;
}

export interface AgentMemoryEntryDto {
	id: string;
	content: string;
	createdAt: string;
	source?: AgentMemoryEntrySourceDto;
	/** Distinct source threads besides the one shown in `source`. */
	otherSourceCount: number;
}

/** Current state of a memory entry that a run recalled. `replaced` means the agent dropped or superseded it. */
export type AgentTraceRecalledMemoryStatus = 'active' | 'replaced' | 'deleted';

/** Current state of a fact that a run flagged for capture. */
export type AgentTraceFlaggedMemoryStatus =
	| 'pending'
	| 'stored'
	| 'replaced'
	| 'failed'
	| 'deleted';

/** The newest evidence for a recalled entry. */
export interface AgentTraceMemoryOriginDto {
	threadId: string;
	/** The requesting user can open this session. */
	canOpen: boolean;
	evidence: string;
	createdAt: string;
}

export interface AgentTraceRecalledMemoryDto {
	entryId: string;
	content: string;
	status: AgentTraceRecalledMemoryStatus;
	origin?: AgentTraceMemoryOriginDto;
}

export interface AgentTraceFlaggedMemoryDto {
	captureId: string;
	content: string;
	evidence: string;
	status: AgentTraceFlaggedMemoryStatus;
}

/** Memory activity of a session, keyed by the `toolCallId` of each recall_memory and flag_memory call. */
export interface AgentThreadMemoryDto {
	recalls: Record<string, AgentTraceRecalledMemoryDto[]>;
	flags: Record<string, AgentTraceFlaggedMemoryDto>;
}

export interface AgentMemoryEntriesPageDto {
	items: AgentMemoryEntryDto[];
	/** Count of all active entries that match the filter, not just this page. */
	total: number;
	nextCursor: string | null;
}

export interface AgentMemorySourceFacetItemDto {
	/** Platform id for integrations, n8n user id for chat surfaces. */
	id: string;
	/** Snapshot of the name. Absent when no name is known. */
	name?: string;
	/** The requesting user. Only set for n8n users. */
	isViewer?: boolean;
}

/** The sources of one integration or chat surface that have active memories. */
export interface AgentMemorySourceFacetGroupDto {
	kind: AgentMemoryFilterSource;
	users: AgentMemorySourceFacetItemDto[];
	/** Slack and Discord only. */
	channels?: AgentMemorySourceFacetItemDto[];
	/** Linear only. */
	teams?: AgentMemorySourceFacetItemDto[];
}

export interface AgentMemorySourceFacetsDto {
	groups: AgentMemorySourceFacetGroupDto[];
}

export interface AgentFileDto {
	id: string;
	agentId: string;
	fileName: string;
	mimeType: string;
	fileSizeBytes: number;
	createdAt: string;
}

export interface AgentVersionListItemDto {
	versionId: string;
	agentId: string;
	createdAt: string;
	updatedAt: string;
	author: string;
	isActive: boolean;
	name?: string | null;
	description?: string | null;
	isCurrent?: boolean;
	lastPublished?: Pick<AgentPublishHistoryItemDto, 'author' | 'createdAt' | 'isLegacy'>;
	/**
	 * Whether this version's config adds the agent to n8n Chat. Only the
	 * single-version endpoint sets it, so the publish modal can say so before it publishes.
	 */
	includesN8nChat?: boolean;
}

export interface AgentPublishHistoryItemDto {
	id: number;
	versionId: string | null;
	name: string | null;
	description: string | null;
	event: 'activated' | 'deactivated';
	author: string;
	createdAt: string;
	endedAt: string | null;
	isActive: boolean;
	isLegacy: boolean;
}

/**
 * Lightweight capability metadata for the AI Agent node card.
 */
export interface AgentCapabilityModel {
	/** Provider prefix of the model id, e.g. 'anthropic'. Empty when the id has no prefix. */
	provider: string;
	/** Model name, e.g. 'claude-sonnet-5-5'. */
	model: string;
}

export interface AgentCapabilityChannel {
	/** Integration platform, e.g. 'slack' | 'telegram' | 'linear'. */
	type: string;
}

export interface AgentCapabilityTool {
	type: 'custom' | 'workflow' | 'node';
	name: string;
	/**
	 * Node type + version for `type: 'node'` tools. Lets the card resolve the
	 * node's display name and group same-node-type tools.
	 * Absent for custom/workflow tools.
	 */
	nodeType?: string;
	nodeTypeVersion?: number;
}

export interface AgentCapabilitySkill {
	id: string;
	name: string;
}

/** MCP servers are named connections; the name is also the SDK tool-name prefix. */
export interface AgentCapabilityMcpServer {
	name: string;
}

export interface AgentCapabilityTask {
	id: string;
	name: string;
	enabled: boolean;
}

export interface AgentCapabilitySummary {
	id: string;
	name: string;
	/** Null when no model is configured yet. */
	model: AgentCapabilityModel | null;
	channels: AgentCapabilityChannel[];
	tools: AgentCapabilityTool[];
	mcpServers: AgentCapabilityMcpServer[];
	skills: AgentCapabilitySkill[];
	tasks: AgentCapabilityTask[];
}

export interface PersistedChildTraceSegment {
	id: string;
	content: string;
	startTime?: number;
	endTime?: number;
}

export interface PersistedChildTraceStep {
	toolCallId: string;
	toolName: string;
	running: boolean;
}

/** A delegated child's trace, captured from forwarded chunks and persisted on
 *  the parent's `delegate_subagent` tool call. */
export interface PersistedChildTrace {
	text: string;
	reasoningSegments: PersistedChildTraceSegment[];
	steps: PersistedChildTraceStep[];
}

/**
 * A file that a workflow or node tool returned. The tool output lists these
 * in its `files` field. The model sees only this metadata, not the bytes.
 */
export interface AgentToolOutputFile {
	fileId: string;
	fileName: string;
	mimeType: string;
	sizeBytes: number;
}

/** A file of an agent session, for the session files list. */
export interface AgentSessionFile extends AgentToolOutputFile {
	/** Where the file came from, e.g. 'chat', 'tool' or 'sandbox'. */
	source: string;
	/** ISO 8601 time when the file was stored. */
	createdAt: string;
}

export interface AgentSessionFilesResponse {
	/** Newest first. One entry for each content, plus each older file without a hash. */
	files: AgentSessionFile[];
}

/** A tool output file that was not stored. The model gets the reason in the tool result. */
export interface AgentToolSkippedFile {
	fileName: string;
	reason: string;
}

export interface AgentPersistedMessageContentPart {
	type: 'text' | 'reasoning' | 'tool-call' | 'file' | (string & {});
	text?: string;
	toolName?: string;
	toolCallId?: string;
	input?: unknown;
	/** HITL payload associated with this tool call, when it suspended. */
	suspendPayload?: unknown;
	state?: string;
	output?: unknown;
	canceled?: boolean;
	error?: string;
	/** Epoch ms when this content part started. */
	startTime?: number;
	/** Epoch ms when this content part settled. */
	endTime?: number;
	/** File parts carry attachment metadata only — bytes are fetched via the attachment download route. */
	fileId?: string;
	fileName?: string;
	mimeType?: string;
	sizeBytes?: number;
	/** Live trace of a delegated child, present only on `delegate_subagent` parts. */
	childTrace?: PersistedChildTrace;
	/** Event name of a `host-event` part. See the `host-event` SSE event. */
	name?: string;
	/** Update key of a `host-event` part. A turn keeps one event for each name and key. */
	key?: string;
	/** Event payload of a `host-event` part. */
	payload?: unknown;
	/** How the tool call ran in a test run (safe testing). */
	simulation?: ToolCallSimulation;
}

/** Platform user who wrote a turn in a shared integration thread. */
export interface AgentMessageAuthor {
	id: string;
	name: string;
}

export interface AgentPersistedMessageDto {
	/** A saved acknowledgement of Stop all tasks. */
	stopReport?: boolean;
	/** Background results that started this turn. */
	backgroundTaskSignal?: AgentBackgroundJobSignal;
	id: string;
	role: 'user' | 'assistant' | (string & {});
	content: AgentPersistedMessageContentPart[];
	/** Set on user turns that came in through a chat integration. */
	author?: AgentMessageAuthor;
	/**
	 * Resources that the user sent with a user turn, for example mentioned
	 * workflows. The system agent provider reads them from the stored model
	 * input, and the chat host shows them. The shape belongs to that provider.
	 */
	references?: unknown[];
	/** Agent-execution turn id when this message was produced from an execution transcript. */
	executionId?: string;
	/** Outcome of the execution that produced this message. */
	executionStatus?: AgentExecutionStatus;
	/**
	 * The recorded run error for a turn that ended in `error` or `interrupted`,
	 * so history renders the same error bubble the live stream showed.
	 */
	executionError?: string;
	/**
	 * Stop code when a model guardrail ended the turn (`guardrail.<kind>.<id>`).
	 * The chat shows the guardrail callout. Budget stops do not use this field.
	 */
	guardrailStopCode?: string;
	/** ISO timestamp of when this turn was recorded. Absent on older history. */
	createdAt?: string;
	/** ISO time when the agent started to work on this turn. Set on assistant messages. */
	turnStartedAt?: string;
	/** ISO time when the agent stopped working on this turn. Absent while it runs. */
	turnStoppedAt?: string;
}

export interface AgentBuilderOpenSuspension {
	toolCallId: string;
	runId: string;
	/** Client-visible suspend payload used to rebuild an interactive card after history reload. */
	suspendPayload?: unknown;
}

export interface AgentChatQueueItem {
	id: string;
	steeringExecutionId: string | null;
	message: string;
	attachments?: Array<{ id: string; fileName: string; mimeType: string; sizeBytes: number }>;
	createdAt: string;
}

export interface AgentChatQueueResponse {
	items: AgentChatQueueItem[];
	steerableExecutionId: string | null;
}

/**
 * Token usage and cost of one agent execution, or a sum of executions.
 * `cacheReadTokens` and `cacheWriteTokens` are subsets of `promptTokens`.
 */
export interface AgentExecutionUsage {
	promptTokens: number | null;
	completionTokens: number | null;
	totalTokens: number | null;
	/** Input tokens read from the provider prompt cache. Part of `promptTokens`. */
	cacheReadTokens: number | null;
	/** Input tokens written to the provider prompt cache. Part of `promptTokens`. */
	cacheWriteTokens: number | null;
	/** Estimated cost in USD. */
	cost: number | null;
}

/** Usage of one execution, with the fields that identify it. */
export interface AgentExecutionUsageEntry extends AgentExecutionUsage {
	executionId: string;
	/** Session thread of the execution. A delegated run has its own child thread. */
	threadId: string;
	/** Execution that delegated this run. Null for a top-level turn. */
	parentExecutionId: string | null;
	status: AgentExecutionStatus;
	model: string | null;
	startedAt: string | null;
	stoppedAt: string | null;
	duration: number;
}

/** Usage of one turn: its own execution, its delegated runs and their sum. */
export interface AgentTurnUsage extends AgentExecutionUsageEntry {
	/** Delegated runs that this turn started, oldest first. */
	descendants: AgentExecutionUsageEntry[];
	/** Sum of the turn's own usage and the usage of all its descendants. */
	total: AgentExecutionUsage;
}

/** Usage of every turn in a system-agent thread, oldest first. */
export interface AgentThreadUsageResponse {
	executions: AgentTurnUsage[];
	/** Sum of all turns and their descendants. */
	total: AgentExecutionUsage;
}

/** Chat history envelope returned by the agent chat messages endpoints. */
export interface AgentChatMessagesResponse {
	messages: AgentPersistedMessageDto[];
	openSuspensions: AgentBuilderOpenSuspension[];
	/**
	 * Running preview turn, including a turn with no recorded output yet.
	 * `null` means that the server found no running execution.
	 * An omitted value means that the endpoint does not report execution state.
	 */
	activeExecutionId?: string | null;
	/**
	 * Cursor of the next older page. `null` means that no older turns exist.
	 * An omitted value means that the response holds the whole thread.
	 */
	nextCursor?: string | null;
	/**
	 * Preview only: the task that this session tests. A schedule test runs once,
	 * so the session takes no further messages.
	 */
	testTaskId?: string;
	/** Preview only: the simulator of a test chat. Absent for a chat that runs live. */
	simulator?: TestChatSimulator;
}

/**
 * Where a test scenario starts. `chat` is a message that the user types in the
 * test chat. `channel` is a message that arrives in a channel, for example
 * `#support`, and `label` is the text of the tag.
 */
export type AgentTestScenarioSource = { type: 'chat' } | { type: 'channel'; label: string };

/** One suggested test scenario for the test chat. */
export interface AgentTestScenario {
	/** The first message of the test chat. */
	prompt: string;
	/** An omitted source means `chat`. */
	source?: AgentTestScenarioSource;
}

/** Suggested starter prompts returned by the test-chat scenario generator. */
export interface GenerateAgentTestScenariosResponse {
	scenarios: AgentTestScenario[];
}

/**
 * One agent as the n8n chat page lists it.
 *
 * Deliberately narrow. Its audience can hold `agent:execute` alone — a
 * `project:chatUser` can start a production chat but has no `agent:read` — so
 * the published instructions, tools and skills must not travel with the list.
 * The page needs a label, an avatar, the owning project, and a user-facing
 * blurb (`description`) to help a chat user pick an agent — nothing else.
 */
export interface AgentChatListItem {
	id: string;
	name: string;
	/** Icon and gradient from the published config; unset when the agent has none. */
	personalisation?: AgentPersonalisation;
	/** User-facing blurb from the published config; unset when the agent has none. */
	description?: string;
	project: { id: string; name: string };
	/** Media types this agent's model accepts as attachments, derived from its published config. */
	attachments: ProviderAttachmentCapabilities;
	/**
	 * `false` for an agent the user owns that is not published to n8n Chat yet.
	 * Its icon, blurb and attachments then come from the draft config.
	 */
	availableInChat: boolean;
}

export interface AgentChatListResponse {
	count: number;
	data: AgentChatListItem[];
}

/**
 * One agent for the n8n Chat page. Chat-only members have no `agent:read`, so the
 * server derives sub-agent names. The list item omits them.
 */
export interface AgentN8nChatAgentDetails extends AgentChatListItem {
	subAgents: Array<{ id: string; name: string }>;
}

/** One of the user's own n8n Chat threads. `agent` is as narrow as {@link AgentChatListItem}. */
export interface AgentN8nChatThreadSummary {
	id: string;
	title: string | null;
	/** A short preview of the first user message. Lists show it until the thread has a title. */
	firstMessage?: string | null;
	updatedAt: string;
	agent: {
		id: string;
		name: string;
		personalisation?: AgentPersonalisation;
		projectId: string;
	};
}

export interface AgentN8nChatThreadsResponse {
	data: AgentN8nChatThreadSummary[];
	nextCursor: string | null;
}

/** One of the user's own threads with a system agent. `projectId` is its working project. */
export interface SystemAgentThreadSummary {
	id: string;
	title: string | null;
	/** A short preview of the first user message. Lists show it until the thread has a title. */
	firstMessage?: string | null;
	updatedAt: string;
	projectId: string;
	/** The memory metadata of the thread, such as the agent that an Assistant thread builds. */
	metadata?: Record<string, unknown>;
}

/** One page of the user's own threads with one system agent, newest first. */
export interface SystemAgentThreadsResponse {
	data: SystemAgentThreadSummary[];
	/** Pass as `cursor` to read the next page. `null` on the last page. */
	nextCursor: string | null;
}

export interface AgentSessionLangSmithExportResponse {
	traceId: string;
}

export interface AgentSessionStopResponse {
	cancelRequested: boolean;
}

export type AgentWakeupTimerMode = 'same_session' | 'new_session';
export type AgentWakeupTimerStatus = 'pending' | 'fired' | 'cancelled';

export interface AgentWakeupTimerDto {
	id: string;
	agentId?: string;
	projectId?: string;
	threadId?: string | null;
	wakeAt: string;
	reason: string;
	mode?: AgentWakeupTimerMode;
	status?: AgentWakeupTimerStatus;
	metadata?: Record<string, unknown> | null;
	/** Spawned thread ID when `mode === 'new_session'`. */
	targetThreadId?: string | null;
	firedAt?: string | null;
	cancelledAt?: string | null;
	createdAt: string;
}

/**
 * Integration type for n8n Chat. Preview injects its tools per run. A configured
 * channel entry enables production chat after publish.
 *
 * Publish is what moves the channel live, so the published snapshot is the
 * source of truth for availability: `AgentRepository.isN8nChatPublished` reads
 * it for one agent, `applyFilters` for the `availableInChat` list filter.
 */
export const N8N_CHAT_INTEGRATION_TYPE = 'n8n_chat' as const;
/**
 * Multivariate PostHog flag for the agents' n8n Chat surfaces. Every variant
 * except `control` turns them on.
 */
export const AGENTS_N8N_CHAT_FLAG = '125_agents_n8n_chat';
/**
 * Instance-level PostHog flag for the sandbox files of agents and the session
 * files panel in the agent chat.
 */
export const AGENT_SANDBOX_FILES_FLAG = '137_agent_sandbox_files';
/**
 * Instance-level PostHog flag for goal-based agent runs (plan tools and background tasks).
 */
export const AGENTS_GOAL_BASED_RUNS_FLAG = '161_agents_goal_based_runs';
/**
 * Instance-level PostHog flag for agent approvals (human review).
 */
export const AGENTS_APPROVALS_FLAG = '164_agents_approvals';
/**
 * Instance-level PostHog flag for shared personal credential support in
 * project agents. Off: agents cannot select or run personal-route credentials.
 * Temporary flag till ACL is implemented and enabled.
 */
export const AGENTS_SHARED_PERSONAL_CREDENTIALS_FLAG = '179_agents_shared_personal_credentials';
/** Fixed tool names for the implicit in-app chat integration (no credential suffixes). */
export const N8N_CHAT_ACTION_TOOL_NAME = 'chat_action' as const;
export const N8N_CHAT_CONTEXT_TOOL_NAME = 'chat_context' as const;
