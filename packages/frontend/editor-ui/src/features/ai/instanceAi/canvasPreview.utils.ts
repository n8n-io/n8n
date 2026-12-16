import {
	AGENT_BUILDER_TOOL_NAMES,
	CHANGE_DATA_TABLES_TOOL_NAME,
	REMOVED_BUILDER_TOOL_NAMES,
	SHARED_BUILDER_TOOL_NAMES,
	WORKFLOW_BUILDER_TOOL_NAMES,
	getDataTableCallAction,
	getExecutionCallAction,
	isFormerWorkflowsTool,
	resolveBuilderToolName,
} from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import {
	artifactToolCalls,
	findLatestInTurns,
	type ArtifactToolCall,
	type ArtifactTurn,
} from './artifactTurns';

export interface ExecutionResult {
	executionId: string;
	status: 'success' | 'error';
	/** ISO timestamp from the run-workflow tool result. Used to detect stale executions. */
	finishedAt?: string;
	/**
	 * Nodes whose output in this execution was simulated (fabricated fixture
	 * data) during n8n Assistant verification. Used to label that data in the
	 * editor and guard against pinning it as if it were real.
	 */
	simulatedNodeNames?: string[];
}

/**
 * A user-triggered (non-agent) preview run remembered on the thread runtime so it
 * survives the preview canvas remounting on a tab switch and is re-seeded on remount.
 */
export interface RememberedManualExecution {
	executionId: string;
	// Agent run shown when the user took over; a different current one means the agent ran again since.
	agentExecutionId: string | undefined;
}

export interface BuildResult {
	workflowId: string;
	/** Unique per build — changes even when the same workflow is rebuilt. */
	toolCallId: string;
}

export interface WorkflowSetupResult {
	workflowId: string;
	/** Unique per operation — changes even when the same workflow is set up again. */
	toolCallId: string;
}

export interface DataTableResult {
	dataTableId: string;
	/** Unique per operation — changes even when the same table is modified again. */
	toolCallId: string;
}

export interface AgentArtifactResult {
	agentId: string;
	projectId?: string;
	/** Unique per operation — changes even when the same agent is modified again. */
	toolCallId: string;
	/** `selected` is an existing Agent that the build is about to change. */
	kind: 'created' | 'selected' | 'mutated';
}

type AgentArtifactTarget = Pick<AgentArtifactResult, 'agentId' | 'projectId'>;

function successResultOf(tc: ArtifactToolCall): Record<string, unknown> | undefined {
	if (tc.isLoading || !isRecord(tc.result) || tc.result.success !== true) return undefined;
	return tc.result;
}

/** The workflow that one `build_workflow` / `submit-workflow` call built, if it succeeded. */
export function getBuildResult(tc: ArtifactToolCall): BuildResult | undefined {
	if (
		tc.toolName !== WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW &&
		tc.toolName !== REMOVED_BUILDER_TOOL_NAMES.SUBMIT_WORKFLOW
	) {
		return undefined;
	}
	const result = successResultOf(tc);
	if (typeof result?.workflowId !== 'string') return undefined;
	return { workflowId: result.workflowId, toolCallId: tc.toolCallId };
}

/**
 * The workflowId and toolCallId of the latest successful
 * workflow_builder_build_workflow / submit-workflow tool result.
 */
export function getLatestBuildResult(turns: readonly ArtifactTurn[]): BuildResult | undefined {
	return findLatestInTurns(turns, getBuildResult);
}

const WORKFLOW_SETUP_TOOLS = new Set<string>([
	'setup-workflow',
	WORKFLOW_BUILDER_TOOL_NAMES.APPLY_WORKFLOW_CREDENTIALS,
]);

function getWorkflowSetupResult(tc: ArtifactToolCall): WorkflowSetupResult | undefined {
	if (!WORKFLOW_SETUP_TOOLS.has(tc.toolName) || !successResultOf(tc)) return undefined;
	const workflowId = tc.args?.workflowId;
	return typeof workflowId === 'string' ? { workflowId, toolCallId: tc.toolCallId } : undefined;
}

/**
 * The workflowId (from args) and toolCallId of the latest successful
 * setup-workflow / workflow_builder_apply_workflow_credentials tool result.
 * These tools modify the workflow (credentials, parameters) but don't return
 * workflowId in the result.
 */
export function getLatestWorkflowSetupResult(
	turns: readonly ArtifactTurn[],
): WorkflowSetupResult | undefined {
	return findLatestInTurns(turns, getWorkflowSetupResult);
}

const WORKFLOW_MUTATING_TOOLS = new Set<string>([
	WORKFLOW_BUILDER_TOOL_NAMES.RESTORE_WORKFLOW_VERSION,
	WORKFLOW_BUILDER_TOOL_NAMES.SETUP_WORKFLOW,
]);

/** Stored calls of the former multi-action workflows tool also count, including its removed `update`. */
function isWorkflowMutatingCall(tc: ArtifactToolCall): boolean {
	if (isFormerWorkflowsTool(tc.toolName) && tc.args?.action === 'update') return true;
	return WORKFLOW_MUTATING_TOOLS.has(resolveBuilderToolName(tc.toolName, tc.args?.action));
}

function getWorkflowUpdateResult(tc: ArtifactToolCall): WorkflowSetupResult | undefined {
	if (!isWorkflowMutatingCall(tc) || !successResultOf(tc)) return undefined;
	const workflowId = tc.args?.workflowId;
	return typeof workflowId === 'string' ? { workflowId, toolCallId: tc.toolCallId } : undefined;
}

/**
 * The workflowId (from args) and toolCallId of the latest successful tool call
 * that mutated the workflow definition (restore_workflow_version /
 * setup_workflow). These modify an existing workflow but are invisible to
 * getLatestBuildResult, and don't reliably return the workflowId in the
 * result, so it is read from the call args. `setup_workflow` is the current
 * path for credential/parameter configuration (the inline setup card); the
 * legacy setup-workflow / workflow_builder_apply_workflow_credentials tools
 * are handled by getLatestWorkflowSetupResult.
 */
export function getLatestWorkflowUpdateResult(
	turns: readonly ArtifactTurn[],
): WorkflowSetupResult | undefined {
	return findLatestInTurns(turns, getWorkflowUpdateResult);
}

/** Tools that read one saved workflow. A list or a search does not count. */
const WORKFLOW_READ_TOOLS = new Set<string>([
	WORKFLOW_BUILDER_TOOL_NAMES.GET_WORKFLOW,
	WORKFLOW_BUILDER_TOOL_NAMES.GET_WORKFLOW_AS_CODE,
]);

function getWorkflowReadResult(tc: ArtifactToolCall): WorkflowSetupResult | undefined {
	const toolName = resolveBuilderToolName(tc.toolName, tc.args?.action);
	if (!WORKFLOW_READ_TOOLS.has(toolName) || tc.isLoading || !isRecord(tc.result)) {
		return undefined;
	}
	// A failed read returns `error` or `found: false` and no `success` flag.
	if (typeof tc.result.error === 'string' || tc.result.found === false) return undefined;
	const workflowId = tc.args?.workflowId;
	return typeof workflowId === 'string' ? { workflowId, toolCallId: tc.toolCallId } : undefined;
}

/** The workflowId (from args) and toolCallId of the latest successful read of one saved workflow. */
export function getLatestWorkflowReadResult(
	turns: readonly ArtifactTurn[],
): WorkflowSetupResult | undefined {
	return findLatestInTurns(turns, getWorkflowReadResult);
}

const WORKFLOW_LOCKING_TOOLS = new Set<string>([
	WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW,
	REMOVED_BUILDER_TOOL_NAMES.BUILD_WORKFLOW_WITH_AGENT,
	WORKFLOW_BUILDER_TOOL_NAMES.APPLY_WORKFLOW_CREDENTIALS,
	'setup-workflow',
	WORKFLOW_BUILDER_TOOL_NAMES.VERIFY_BUILT_WORKFLOW,
]);

/**
 * An in-flight build of a new workflow in a turn that announced `workflowId`.
 * The build saves the workflow and announces its setup before it returns.
 */
function isAnnouncedBuild(turn: ArtifactTurn, workflowId: string): boolean {
	if (turn.announcedWorkflowId !== workflowId) return false;
	return turn.toolCalls.some(
		(call) =>
			call.isLoading &&
			call.toolName === WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW &&
			!call.args?.workflowId,
	);
}

function isTurnEditingWorkflow(turn: ArtifactTurn, workflowId: string): boolean {
	const turns = [turn];
	if (
		turn.isLive &&
		(getLatestBuildResult(turns)?.workflowId === workflowId ||
			getLatestWorkflowSetupResult(turns)?.workflowId === workflowId ||
			getLatestWorkflowUpdateResult(turns)?.workflowId === workflowId ||
			turn.toolCalls.some(
				(call) =>
					resolveBuilderToolName(call.toolName, call.args?.action) ===
						SHARED_BUILDER_TOOL_NAMES.SETUP_CREDENTIALS &&
					isRecord(call.result) &&
					call.result.announced === true &&
					call.result.preBuild === true &&
					call.result.workflowId === workflowId,
			) ||
			isAnnouncedBuild(turn, workflowId))
	) {
		return true;
	}

	for (const tc of turn.toolCalls) {
		if (!tc.isLoading || tc.args?.workflowId !== workflowId) continue;
		if (WORKFLOW_LOCKING_TOOLS.has(tc.toolName)) return true;
		if (getExecutionCallAction(tc.toolName, tc.args.action) === 'run') return true;
		if (isWorkflowMutatingCall(tc)) return true;
	}
	return false;
}

/**
 * Whether the agent is actively working on `workflowId` — used to lock the
 * artifact canvas while a build/edit/verification is in flight so the user
 * can't execute or edit into a mid-stream conflict. Either signal is enough:
 *   1. A live turn has already built/updated/set up this workflow, or the
 *      setup flow announced it for an in-flight build. This covers short gaps
 *      between tool calls while the turn is still running.
 *   2. An in-flight workflow-affecting tool call targets the workflow — the
 *      build/setup/verify tools, `executions.run`, `restore_workflow_version`
 *      or `setup_workflow`. Read-only workflow tools (including historical
 *      get-json events, get, list, …) don't lock.
 */
export function isAgentEditingWorkflow(
	turns: readonly ArtifactTurn[],
	workflowId: string,
): boolean {
	return turns.some((turn) => isTurnEditingWorkflow(turn, workflowId));
}

/** The agent a successful `agent_builder_select_agent` call selected, if any. */
function getSelectedAgentId(tc: ArtifactToolCall): string | undefined {
	if (tc.toolName !== AGENT_BUILDER_TOOL_NAMES.SELECT_AGENT || tc.isLoading) return undefined;
	if (!isRecord(tc.result) || tc.result.ok !== true) return undefined;
	return typeof tc.result.agentId === 'string' ? tc.result.agentId : undefined;
}

/**
 * The agent the turn's latest successful `agent_builder_select_agent` call
 * selected. An earlier selection no longer counts once the turn selects another agent.
 */
function getLatestSelectedAgentId(turn: ArtifactTurn): string | undefined {
	return findLatestInTurns([turn], getSelectedAgentId);
}

/** Ids of the agents that live turns selected last with `agent_builder_select_agent`. */
export function getActiveSelectedAgentIds(turns: readonly ArtifactTurn[]): Set<string> {
	const ids = new Set<string>();
	for (const turn of turns) {
		if (!turn.isLive) continue;
		const agentId = getLatestSelectedAgentId(turn);
		if (agentId) ids.add(agentId);
	}
	return ids;
}

/**
 * Whether the AI is actively working on agent `agentId` — used to lock the
 * agent artifact editor while a build is in flight so user edits can't race
 * builder config writes (the post-build refetch would clobber them). A live
 * turn counts when either:
 *   1. It selected this agent last with `agent_builder_select_agent` — covers
 *      the whole build, including the reads and questions before the first
 *      config write.
 *   2. It has already created/mutated this agent.
 */
export function isAgentEditingAgent(turns: readonly ArtifactTurn[], agentId: string): boolean {
	return turns.some(
		(turn) =>
			turn.isLive &&
			(getLatestSelectedAgentId(turn) === agentId ||
				getLatestAgentArtifactResult([turn])?.agentId === agentId),
	);
}

const DATA_TABLE_PREVIEW_ACTIONS = new Set([
	'schema',
	'query',
	'create',
	'insert-rows',
	'update-rows',
	'delete-rows',
	'add-column',
	'delete-column',
	'rename-column',
]);

/** Per-action check that the result contains a table reference worth previewing. */
const RESULT_VALIDATORS: Record<string, (result: Record<string, unknown>) => boolean> = {
	schema: (r) => Array.isArray(r.columns),
	query: (r) => Array.isArray(r.data),
	'insert-rows': (r) => typeof r.insertedCount === 'number',
	'update-rows': (r) => typeof r.updatedCount === 'number',
	'add-column': (r) => r.column !== null && r.column !== undefined && typeof r.column === 'object',
	'delete-rows': (r) => r.success === true,
	'delete-column': (r) => r.success === true,
	'rename-column': (r) => r.success === true,
};

function extractDataTableId(
	action: string,
	result: Record<string, unknown>,
	args: Record<string, unknown> | undefined,
): string | undefined {
	if (action === 'create') {
		if (result.table && typeof result.table === 'object') {
			const table = result.table as Record<string, unknown>;
			if (typeof table.id === 'string') return table.id;
		}
		return undefined;
	}

	const isValid = RESULT_VALIDATORS[action];
	if (isValid?.(result)) {
		if (typeof result.dataTableId === 'string') return result.dataTableId;
		if (typeof args?.dataTableId === 'string') return args.dataTableId;
	}

	return undefined;
}

/** A table of a `change_data_tables` result, as the run reports it. */
export interface BatchDataTable {
	id: string;
	name: string;
	projectId?: string;
}

interface BatchTableChange {
	action: string;
	table: BatchDataTable;
}

function toBatchTableChange(entry: unknown): BatchTableChange[] {
	if (!isRecord(entry) || typeof entry.action !== 'string' || !isRecord(entry.table)) return [];
	const { id, name, projectId } = entry.table;
	if (typeof id !== 'string' || typeof name !== 'string') return [];
	const table: BatchDataTable = { id, name };
	if (typeof projectId === 'string') table.projectId = projectId;
	return [{ action: entry.action, table }];
}

/** The applied changes of a finished batch. A failed batch still reports what it applied. */
function batchTableChanges(tc: ArtifactToolCall): BatchTableChange[] {
	if (tc.toolName !== CHANGE_DATA_TABLES_TOOL_NAME || tc.isLoading || !isRecord(tc.result)) {
		return [];
	}
	const applied: unknown[] = Array.isArray(tc.result.applied) ? tc.result.applied : [];
	return applied.flatMap(toBatchTableChange);
}

function batchDeletedTableIds(changes: BatchTableChange[]): Set<string> {
	return new Set(changes.filter(({ action }) => action === 'delete').map(({ table }) => table.id));
}

/**
 * Tables that a `change_data_tables` call changed and did not delete, in the
 * order of its applied changes. A table can occur more than once.
 */
export function getChangedDataTablesFromBatch(tc: ArtifactToolCall): BatchDataTable[] {
	const changes = batchTableChanges(tc);
	const deleted = batchDeletedTableIds(changes);
	return changes.map(({ table }) => table).filter(({ id }) => !deleted.has(id));
}

function getDeletedDataTableIds(tc: ArtifactToolCall): string[] | undefined {
	if (tc.toolName === CHANGE_DATA_TABLES_TOOL_NAME) {
		const deleted = [...batchDeletedTableIds(batchTableChanges(tc))];
		return deleted.length > 0 ? deleted : undefined;
	}
	if (getDataTableCallAction(tc.toolName, tc.args?.action) !== 'delete') return undefined;
	if (!successResultOf(tc)) return undefined;
	return typeof tc.args?.dataTableId === 'string' ? [tc.args.dataTableId] : undefined;
}

/** The IDs of the tables that the latest successful table deletion removed. */
export function getLatestDeletedDataTableIds(turns: readonly ArtifactTurn[]): string[] {
	return findLatestInTurns(turns, getDeletedDataTableIds) ?? [];
}

/** The last table that a batch changed and kept, so the preview shows it. */
function getBatchDataTableResult(tc: ArtifactToolCall): DataTableResult | undefined {
	const table = getChangedDataTablesFromBatch(tc).at(-1);
	return table ? { dataTableId: table.id, toolCallId: tc.toolCallId } : undefined;
}

function getDataTableResult(tc: ArtifactToolCall): DataTableResult | undefined {
	if (tc.toolName === CHANGE_DATA_TABLES_TOOL_NAME) return getBatchDataTableResult(tc);
	const action = getDataTableCallAction(tc.toolName, tc.args?.action) ?? '';
	if (!DATA_TABLE_PREVIEW_ACTIONS.has(action) || tc.isLoading || !isRecord(tc.result)) {
		return undefined;
	}
	const dataTableId = extractDataTableId(action, tc.result, tc.args);
	return dataTableId ? { dataTableId, toolCallId: tc.toolCallId } : undefined;
}

export function getLatestDataTableResult(
	turns: readonly ArtifactTurn[],
): DataTableResult | undefined {
	return findLatestInTurns(turns, getDataTableResult);
}

/** Name of the n8n Assistant tool that manages skills in the skills hub. */
export const SKILLS_TOOL_NAME = 'skills';

const SKILL_WRITE_ACTIONS = new Set(['create', 'update']);

const UNTRUSTED_DATA_PATTERN = /^<untrusted_data\b[^>]*>\n([\s\S]*)\n<\/untrusted_data>$/;

/** The tool result inside the `<untrusted_data>` wrapper of a tool with `untrustedOutput()`. */
export function unwrapUntrustedToolResult(result: unknown): unknown {
	if (!isRecord(result) || result.type !== 'content' || !Array.isArray(result.value)) {
		return result;
	}
	const [part]: unknown[] = result.value;
	if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return result;
	const json = UNTRUSTED_DATA_PATTERN.exec(part.text)?.[1];
	if (json === undefined) return result;
	try {
		const parsed: unknown = JSON.parse(json);
		return parsed;
	} catch {
		return result;
	}
}

export interface SkillArtifact {
	skillId: string;
	name?: string;
}

export type SkillArtifactResult = ToolArtifactResult<SkillArtifact>;

/**
 * The skill that a finished `skills` call created or saved. Only a successful
 * create or update counts: a list, a get, a delete, a denied or a refused call
 * does not make the skill an artifact.
 */
export function getSkillArtifactFromToolCall(tc: ArtifactToolCall): SkillArtifact | undefined {
	if (tc.toolName !== SKILLS_TOOL_NAME || tc.isLoading) return undefined;
	const action = tc.args?.action;
	if (typeof action !== 'string' || !SKILL_WRITE_ACTIONS.has(action)) return undefined;
	const result = unwrapUntrustedToolResult(tc.result);
	if (!isRecord(result) || result.success !== true) return undefined;

	// create: { success, skill: { id, name, ... } }. update: { success, saved: { id, name? } }.
	const written = action === 'create' ? result.skill : result.saved;
	if (!isRecord(written)) return undefined;
	const skillId =
		typeof written.id === 'string'
			? written.id
			: typeof tc.args?.skillId === 'string'
				? tc.args.skillId
				: undefined;
	if (!skillId) return undefined;
	const name =
		typeof written.name === 'string' && written.name.trim() !== '' ? written.name : undefined;
	return { skillId, ...(name ? { name } : {}) };
}

export type ToolArtifactResult<T> = T & {
	/** Unique per operation — changes even when the same artifact is saved again. */
	toolCallId: string;
};

/** The latest artifact that `extract` finds in a tool call. */
function getLatestToolArtifactResult<T extends object>(
	turns: readonly ArtifactTurn[],
	extract: (tc: ArtifactToolCall) => T | undefined,
): ToolArtifactResult<T> | undefined {
	return findLatestInTurns(turns, (tc) => {
		const artifact = extract(tc);
		return artifact ? { ...artifact, toolCallId: tc.toolCallId } : undefined;
	});
}

/** The latest skill that the assistant created or saved with the `skills` tool. */
export function getLatestSkillArtifactResult(
	turns: readonly ArtifactTurn[],
): SkillArtifactResult | undefined {
	return getLatestToolArtifactResult(turns, getSkillArtifactFromToolCall);
}

/** The app tools whose result is a created or committed app. */
const APP_WRITE_TOOL_NAMES = new Set<string>([
	SHARED_BUILDER_TOOL_NAMES.CREATE_APP,
	SHARED_BUILDER_TOOL_NAMES.COMMIT_APP,
]);

export interface AppArtifact {
	appId: string;
	name: string;
	projectId: string;
}

/** The app that a finished `create_app` or `commit_app` call created or committed. */
export function getAppArtifactFromToolCall(tc: ArtifactToolCall): AppArtifact | undefined {
	if (!APP_WRITE_TOOL_NAMES.has(tc.toolName) || tc.isLoading) return undefined;
	const result = unwrapUntrustedToolResult(tc.result);
	if (!isRecord(result) || !isRecord(result.app)) return undefined;
	const { id, name, projectId } = result.app;
	if (typeof id !== 'string' || typeof name !== 'string' || typeof projectId !== 'string') {
		return undefined;
	}
	return { appId: id, name, projectId };
}

const APP_VERSION_TOOL_NAMES = new Set<string>([
	SHARED_BUILDER_TOOL_NAMES.COMMIT_APP,
	SHARED_BUILDER_TOOL_NAMES.BIND_APP_RESOURCE,
	SHARED_BUILDER_TOOL_NAMES.UNBIND_APP_RESOURCE,
]);

export interface AppVersionWrite {
	versionId: string;
	baseVersionId: string | null | undefined;
}

export function getAppVersionWrites(turns: readonly ArtifactTurn[]): AppVersionWrite[] {
	const writes: AppVersionWrite[] = [];
	for (const tc of artifactToolCalls(turns)) {
		if (!APP_VERSION_TOOL_NAMES.has(tc.toolName) || tc.isLoading) continue;
		const result = unwrapUntrustedToolResult(tc.result);
		if (!isRecord(result) || typeof result.versionId !== 'string') continue;
		const base = result.baseVersionId;
		writes.push({
			versionId: result.versionId,
			baseVersionId: typeof base === 'string' || base === null ? base : undefined,
		});
	}
	return writes;
}

const APP_TARGET_TOOL_NAMES = new Set<string>([
	SHARED_BUILDER_TOOL_NAMES.OPEN_APP,
	SHARED_BUILDER_TOOL_NAMES.BIND_APP_RESOURCE,
	SHARED_BUILDER_TOOL_NAMES.UNBIND_APP_RESOURCE,
	SHARED_BUILDER_TOOL_NAMES.COMMIT_APP,
	SHARED_BUILDER_TOOL_NAMES.DISCARD_APP_CHANGES,
]);

/** Whether a turn that the agent still works on created the app or works on it with the app tools. */
export function isAppInLiveTurn(turns: readonly ArtifactTurn[], appId: string): boolean {
	return turns.some(
		(turn) =>
			turn.isLive &&
			turn.toolCalls.some(
				(tc) =>
					getAppArtifactFromToolCall(tc)?.appId === appId ||
					(APP_TARGET_TOOL_NAMES.has(tc.toolName) && tc.args.appId === appId),
			),
	);
}

/** The app that a finished `open_app` call put into the workspace, unless it was open already. */
function getOpenedAppId(tc: ArtifactToolCall): string | undefined {
	if (tc.toolName !== SHARED_BUILDER_TOOL_NAMES.OPEN_APP || tc.isLoading) return undefined;
	const result = unwrapUntrustedToolResult(tc.result);
	if (!isRecord(result) || typeof result.path !== 'string' || result.alreadyOpen === true) {
		return undefined;
	}
	return typeof tc.args.appId === 'string' ? tc.args.appId : undefined;
}

/**
 * The latest app that the assistant opened or committed with the app tools. Its
 * preview opens then, not on `create_app`, because the app has no build before.
 */
export function getLatestAppPreviewResult(
	turns: readonly ArtifactTurn[],
): ToolArtifactResult<{ appId: string }> | undefined {
	return getLatestToolArtifactResult(turns, (tc) => {
		const appId =
			getOpenedAppId(tc) ??
			(tc.toolName === SHARED_BUILDER_TOOL_NAMES.COMMIT_APP
				? getAppArtifactFromToolCall(tc)?.appId
				: undefined);
		return appId ? { appId } : undefined;
	});
}

/** `DOMAIN_TOOL_IDS.CUSTOM_MCP_SERVERS` in `@n8n/instance-ai`, which the editor does not import. */
export const CUSTOM_MCP_SERVERS_TOOL_NAME = 'custom-mcp-servers';

export interface McpServerLookupEntry {
	id: string;
	name: string;
	projectId?: string;
}

export type McpServerMutationEvent =
	| { toolCallId: string; serverId: string; kind: 'deleted' }
	| {
			toolCallId: string;
			serverId: string;
			kind: 'created' | 'mutated';
			name: string;
			projectId?: string;
	  };

function toMcpServerLookupEntry(value: unknown): McpServerLookupEntry | undefined {
	if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') {
		return undefined;
	}
	const name = value.name.trim();
	if (!name) return undefined;
	const projectId =
		typeof value.projectId === 'string' && value.projectId.trim() !== ''
			? value.projectId
			: undefined;
	return { id: value.id, name, ...(projectId ? { projectId } : {}) };
}

/** Servers named in a `custom-mcp-servers` list or get result, for name linking and metadata lookup. */
export function getMcpServerLookupEntriesFromToolCall(
	tc: ArtifactToolCall,
): McpServerLookupEntry[] {
	if (tc.toolName !== CUSTOM_MCP_SERVERS_TOOL_NAME || tc.isLoading) return [];
	const result = unwrapUntrustedToolResult(tc.result);
	if (!isRecord(result)) return [];
	if (Array.isArray(result.servers)) {
		return result.servers
			.map(toMcpServerLookupEntry)
			.filter((entry): entry is McpServerLookupEntry => entry !== undefined);
	}
	const single = toMcpServerLookupEntry(result.server);
	return single ? [single] : [];
}

/**
 * The custom MCP server that a finished `custom-mcp-servers` write created, mutated, or deleted.
 * Denied, refused, failed, or read-only calls return `undefined`.
 */
export function getMcpServerMutationEventFromToolCall(
	tc: ArtifactToolCall,
): McpServerMutationEvent | undefined {
	if (tc.toolName !== CUSTOM_MCP_SERVERS_TOOL_NAME || tc.isLoading) return undefined;
	const result = unwrapUntrustedToolResult(tc.result);
	if (!isRecord(result) || result.success !== true) return undefined;

	const action = typeof tc.args?.action === 'string' ? tc.args.action : undefined;
	if (action !== 'create' && result.serverMutated !== true) return undefined;

	if (action === 'delete') {
		return typeof result.serverId === 'string'
			? { toolCallId: tc.toolCallId, serverId: result.serverId, kind: 'deleted' }
			: undefined;
	}

	// Every other write returns the server summary.
	const server = toMcpServerLookupEntry(result.server);
	if (!server) return undefined;
	return {
		toolCallId: tc.toolCallId,
		serverId: server.id,
		kind: action === 'create' ? 'created' : 'mutated',
		name: server.name,
		...(server.projectId ? { projectId: server.projectId } : {}),
	};
}

/**
 * Every finished `custom-mcp-servers` write across the turns, oldest first.
 * Approvals can finish in any order, so callers compare seen toolCallIds rather than only the last.
 */
export function getMcpServerMutationEvents(
	turns: readonly ArtifactTurn[],
): McpServerMutationEvent[] {
	const events: McpServerMutationEvent[] = [];
	for (const tc of artifactToolCalls(turns)) {
		const event = getMcpServerMutationEventFromToolCall(tc);
		if (event) events.push(event);
	}
	return events;
}

/** Whether a live turn works on server `serverId` with `custom-mcp-servers`, or created it. */
export function isMcpServerInLiveTurn(turns: readonly ArtifactTurn[], serverId: string): boolean {
	return turns.some(
		(turn) =>
			turn.isLive &&
			turn.toolCalls.some((tc) => {
				if (tc.toolName !== CUSTOM_MCP_SERVERS_TOOL_NAME) return false;
				if (tc.args?.serverId === serverId) return true;
				if (tc.isLoading) return false;
				const result = unwrapUntrustedToolResult(tc.result);
				return isRecord(result) && toMcpServerLookupEntry(result.server)?.id === serverId;
			}),
	);
}

function getAgentArtifactResult(tc: ArtifactToolCall): AgentArtifactResult | undefined {
	if (tc.isLoading || !isRecord(tc.result)) return undefined;
	const result = tc.result;
	if (typeof result.agentId !== 'string') return undefined;

	// The agent runs the builder tools itself, so their results carry the agent identity.
	const target: AgentArtifactTarget = {
		agentId: result.agentId,
		...(typeof result.projectId === 'string' ? { projectId: result.projectId } : {}),
	};
	if (tc.toolName === AGENT_BUILDER_TOOL_NAMES.SELECT_AGENT) {
		if (result.ok !== true) return undefined;
		return {
			...target,
			toolCallId: tc.toolCallId,
			kind: result.agentChange === 'created' ? 'created' : 'selected',
		};
	}
	if (result.configMutated === true) {
		return { ...target, toolCallId: tc.toolCallId, kind: 'mutated' };
	}
	return undefined;
}

/** The latest Agent that a tool call created, selected or changed. */
export function getLatestAgentArtifactResult(
	turns: readonly ArtifactTurn[],
): AgentArtifactResult | undefined {
	return findLatestInTurns(turns, getAgentArtifactResult);
}

/** Builder tool calls whose success means the persisted agent changed in a panel-visible way. */
export interface AgentConfigMutationResult {
	agentId: string;
	/** Unique per mutation — a later mutation in the same build re-fires watchers. */
	toolCallId: string;
}

function getAgentConfigMutation(tc: ArtifactToolCall): AgentConfigMutationResult | undefined {
	if (tc.isLoading || !isRecord(tc.result) || tc.result.configMutated !== true) return undefined;
	const { agentId } = tc.result;
	return typeof agentId === 'string' ? { agentId, toolCallId: tc.toolCallId } : undefined;
}

/** The latest resolved tool call stamped with `configMutated: true` by the backend. */
export function getLatestAgentConfigMutation(
	turns: readonly ArtifactTurn[],
): AgentConfigMutationResult | undefined {
	return findLatestInTurns(turns, getAgentConfigMutation);
}

/**
 * The latest completed run-workflow result per workflowId. Used to restore
 * execution status from historical messages after page refresh.
 */
export function getExecutionResultsByWorkflow(
	turns: readonly ArtifactTurn[],
): Map<string, ExecutionResult> {
	const results = new Map<string, ExecutionResult>();
	for (const tc of artifactToolCalls(turns)) {
		const isExecutionRun = getExecutionCallAction(tc.toolName, tc.args?.action) === 'run';
		const isVerificationRun = tc.toolName === WORKFLOW_BUILDER_TOOL_NAMES.VERIFY_BUILT_WORKFLOW;
		if ((!isExecutionRun && !isVerificationRun) || tc.isLoading) continue;
		const result = tc.result;
		const workflowId = tc.args?.workflowId;
		if (
			isRecord(result) &&
			typeof workflowId === 'string' &&
			typeof result.executionId === 'string' &&
			(result.status === 'success' || result.status === 'error')
		) {
			const simulatedNodeNames = getSimulatedNodeNames(result);
			results.set(workflowId, {
				executionId: result.executionId,
				status: result.status,
				...(typeof result.finishedAt === 'string' ? { finishedAt: result.finishedAt } : {}),
				...(simulatedNodeNames.length > 0 ? { simulatedNodeNames } : {}),
			});
		}
	}
	return results;
}

/** Simulated node names from a workflow_builder_verify_built_workflow result (`simulatedNodes: [{nodeName, reason}]`). */
function getSimulatedNodeNames(result: object): string[] {
	if (!('simulatedNodes' in result) || !Array.isArray(result.simulatedNodes)) return [];
	return result.simulatedNodes
		.map((entry) =>
			isRecord(entry) && typeof entry.nodeName === 'string' ? entry.nodeName : undefined,
		)
		.filter((name): name is string => name !== undefined);
}
