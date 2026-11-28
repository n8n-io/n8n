import { reactive, watch } from 'vue';
import {
	AGENT_BUILDER_TOOL_NAMES,
	DATA_TABLE_TOOL_NAMES,
	REMOVED_BUILDER_TOOL_NAMES,
	SHARED_BUILDER_TOOL_NAMES,
	WORKFLOW_BUILDER_TOOL_NAMES,
	WORKFLOW_TOOL_NAMES,
	getDataTableCallAction,
	isFormerWorkflowsTool,
	resolveBuilderToolName,
} from '@n8n/api-types';
import type {
	InstanceAiAppTarget,
	InstanceAiMcpServerTarget,
	InstanceAiWorkflowAttachment,
} from '@n8n/api-types';

import type { ArtifactToolCall, ArtifactTurn } from './artifactTurns';
import {
	getAppArtifactFromToolCall,
	getChangedDataTablesFromBatch,
	getMcpServerLookupEntriesFromToolCall,
	getMcpServerMutationEventFromToolCall,
	getSkillArtifactFromToolCall,
} from './canvasPreview.utils';

export type ResourceEntry = {
	type: 'workflow' | 'credential' | 'data-table' | 'agent' | 'skill' | 'app' | 'mcp-server';
	id: string;
	name: string;
	createdAt?: string;
	updatedAt?: string;
	projectId?: string;
	/**
	 * Set to true when the run-finish reap archived this workflow — a
	 * stepping-stone the agent created but never promoted to the main
	 * deliverable. The artifacts panel renders these as dimmed with an
	 * "Archived" label.
	 */
	archived?: boolean;
	/**
	 * A new-agent artifact with no agent row behind it yet. The builder renders
	 * it from a local default config and persists on the first real edit.
	 */
	pending?: boolean;
	/** True when `name` is a generic placeholder because no real name is known yet. */
	isFallbackName?: boolean;
};

/**
 * How a produced artifact first entered the thread: the agent built or edited
 * it (`built`), the agent read it in a lookup that opens a tab (`fetched`), a
 * message or the editor hand-off attached it (`attached`), or the user
 * mentioned it from the composer (`mentioned`). A mention reaches the thread
 * as a message attachment, so `sendMessage` seeds `mentioned` before the
 * message lands. Telemetry only; the panel does not show it.
 */
export type ArtifactOrigin = 'built' | 'fetched' | 'attached' | 'mentioned';

// ---------------------------------------------------------------------------
// Internal helpers (defined before use to satisfy no-use-before-define)
// ---------------------------------------------------------------------------

interface Collections {
	/** Resources produced/mutated by the agent in this thread, keyed by resource ID. */
	produced: Map<string, ResourceEntry>;
	/** Every resource seen in any tool call, keyed by lowercased name. */
	byName: Map<string, ResourceEntry>;
	/** Produced resources keyed by lowercased name; safe for markdown auto-linking. */
	linkableByName: Map<string, ResourceEntry>;
	/** Origin of each produced resource, set by its first intake and never overwritten. */
	origins: Map<string, ArtifactOrigin>;
	/** Origin the current collection phase stamps on resources it records for the first time. */
	intake: ArtifactOrigin;
	/** Every name recorded for each agent id, to tell a stale metadata name from a user rename. */
	agentNames: Map<string, Set<string>>;
	/** Custom MCP servers seen in list/get results, so later tool mutations resolve name and projectId. */
	mcpServersById: Map<string, ResourceEntry>;
	/** Custom MCP servers deleted in this thread; kept out of produced artifacts and name links. */
	deletedMcpServerIds: Set<string>;
}

/**
 * A blank string is treated as absent. Every caller uses the result as the head
 * of a fallback chain, so a blank name from a patch call would otherwise beat
 * the known name and re-key the indexes under an empty string.
 */
function optionalString(val: unknown): string | undefined {
	if (typeof val !== 'string') return undefined;
	const trimmed = val.trim();
	return trimmed === '' ? undefined : trimmed;
}

type RecordProducedOptions = {
	linkable?: boolean;
};

type AgentBuilderTargetMetadata = {
	agentId: string;
	projectId: string;
	name?: string;
};

type PendingAgentTargetMetadata = {
	agentId: string;
	projectId: string;
	name: string;
};

/**
 * Upsert a produced artifact. When an entry for the same `id` already exists,
 * optional fields provided by the new call win; fields it omits are preserved
 * from the existing entry. Callers are responsible for resolving `name` using
 * the existing entry as a fallback so partial updates (e.g. a patch
 * `workflow_builder_build_workflow` call that carries only a `workflowId`) don't regress a
 * known name to 'Untitled'.
 */
function recordProduced(
	col: Collections,
	entry: ResourceEntry,
	options: RecordProducedOptions = {},
): void {
	const existing = col.produced.get(entry.id);
	const existingLinkKey = existing?.name.toLowerCase();
	const wasLinkable =
		existingLinkKey !== undefined && col.linkableByName.get(existingLinkKey)?.id === entry.id;
	const shouldLink = options.linkable !== false || wasLinkable;
	const merged: ResourceEntry = existing
		? {
				type: entry.type,
				id: entry.id,
				name: entry.name,
				createdAt: entry.createdAt ?? existing.createdAt,
				updatedAt: entry.updatedAt ?? existing.updatedAt,
				projectId: entry.projectId ?? existing.projectId,
				...(entry.isFallbackName ? { isFallbackName: true } : {}),
			}
		: entry;
	col.produced.set(entry.id, merged);
	if (merged.type === 'agent') {
		const names = col.agentNames.get(merged.id) ?? new Set<string>();
		names.add(merged.name);
		col.agentNames.set(merged.id, names);
	}
	if (!col.origins.has(entry.id)) col.origins.set(entry.id, col.intake);
	if (existing && existing.name.toLowerCase() !== merged.name.toLowerCase()) {
		col.byName.delete(existing.name.toLowerCase());
		if (wasLinkable) col.linkableByName.delete(existing.name.toLowerCase());
	}
	col.byName.set(merged.name.toLowerCase(), merged);
	if (shouldLink) col.linkableByName.set(merged.name.toLowerCase(), merged);
}

function indexByName(col: Collections, entry: ResourceEntry): void {
	col.byName.set(entry.name.toLowerCase(), entry);
}

function entryFromListItem(
	type: ResourceEntry['type'],
	obj: Record<string, unknown>,
): ResourceEntry | undefined {
	if (typeof obj.name !== 'string' || typeof obj.id !== 'string') return undefined;
	const entry: ResourceEntry = { type, id: obj.id, name: obj.name };
	const createdAt = optionalString(obj.createdAt);
	const updatedAt = optionalString(obj.updatedAt);
	const projectId = optionalString(obj.projectId);
	if (createdAt !== undefined) entry.createdAt = createdAt;
	if (updatedAt !== undefined) entry.updatedAt = updatedAt;
	if (projectId !== undefined) entry.projectId = projectId;
	return entry;
}

/** Tools whose results may contain resource info (workflows, credentials, data tables). */
const ARTIFACT_TOOLS = new Set<string>([
	WORKFLOW_BUILDER_TOOL_NAMES.BUILD_WORKFLOW,
	REMOVED_BUILDER_TOOL_NAMES.BUILD_WORKFLOW_WITH_AGENT,
	AGENT_BUILDER_TOOL_NAMES.BUILD_AGENT,
	REMOVED_BUILDER_TOOL_NAMES.SUBMIT_WORKFLOW,
	WORKFLOW_BUILDER_TOOL_NAMES.APPLY_WORKFLOW_CREDENTIALS,
	...WORKFLOW_TOOL_NAMES,
	SHARED_BUILDER_TOOL_NAMES.LIST_CREDENTIALS,
	SHARED_BUILDER_TOOL_NAMES.SETUP_CREDENTIALS,
	...DATA_TABLE_TOOL_NAMES,
	'insert-data-table-rows',
	'update-data-table-rows',
	'delete-data-table-rows',
]);
const WORKFLOW_MUTATING_TOOLS = new Set<string>([
	WORKFLOW_BUILDER_TOOL_NAMES.RESTORE_WORKFLOW_VERSION,
	WORKFLOW_BUILDER_TOOL_NAMES.SETUP_WORKFLOW,
]);
// Tools that read without changing anything. Their results still register a
// tab (a small `get_workflow` returns the document itself), but the tab is fetched, not built.
const WORKFLOW_READ_TOOLS = new Set<string>([
	WORKFLOW_BUILDER_TOOL_NAMES.LIST_WORKFLOWS,
	WORKFLOW_BUILDER_TOOL_NAMES.GET_WORKFLOW_NODE_USAGE,
	WORKFLOW_BUILDER_TOOL_NAMES.GET_WORKFLOW,
	WORKFLOW_BUILDER_TOOL_NAMES.GET_WORKFLOW_AS_CODE,
	WORKFLOW_BUILDER_TOOL_NAMES.VALIDATE_WORKFLOW,
	WORKFLOW_BUILDER_TOOL_NAMES.LIST_WORKFLOW_VERSIONS,
]);
const DATA_TABLE_READ_ACTIONS = new Set<string>(['schema', 'query']);

function isDataTableReadCall(tc: ArtifactToolCall): boolean {
	const action = getDataTableCallAction(tc.toolName, tc.args?.action);
	return action !== undefined && DATA_TABLE_READ_ACTIONS.has(action);
}

/** Origin for whatever a tool call registers, judged by what the call did, not by its result shape. */
function toolCallOrigin(tc: ArtifactToolCall): ArtifactOrigin {
	if (WORKFLOW_READ_TOOLS.has(resolveBuilderToolName(tc.toolName, tc.args?.action)))
		return 'fetched';
	if (isDataTableReadCall(tc)) return 'fetched';
	return 'built';
}
/**
 * Agent builder results: a successful `agent_builder_select_agent`, and any builder tool
 * stamped with `configMutated: true`. Both carry `agentId`, `projectId`, and `agentName`.
 * Selecting an existing Agent registers it before its first change, so its tab opens
 * when the build starts.
 */
function extractFromAgentBuilderResult(tc: ArtifactToolCall, col: Collections): void {
	if (!tc.result || typeof tc.result !== 'object') return;
	const result = tc.result as Record<string, unknown>;
	if (typeof result.agentId !== 'string') return;
	const isSelected = tc.toolName === AGENT_BUILDER_TOOL_NAMES.SELECT_AGENT && result.ok === true;
	if (!isSelected && result.configMutated !== true) return;

	const existing = col.produced.get(result.agentId);
	const entry: ResourceEntry = {
		type: 'agent',
		id: result.agentId,
		name: optionalString(result.agentName) ?? existing?.name ?? 'Untitled',
	};
	const projectId = optionalString(result.projectId);
	if (projectId !== undefined) entry.projectId = projectId;
	recordProduced(col, entry);
}

/**
 * Skills hub results: a successful `skills` create or update. A list or get only
 * reads the skill, so it does not register an artifact.
 */
function extractFromSkillsResult(tc: ArtifactToolCall, col: Collections): void {
	const skill = getSkillArtifactFromToolCall(tc);
	if (!skill) return;
	const existing = col.produced.get(skill.skillId);
	recordProduced(col, {
		type: 'skill',
		id: skill.skillId,
		name: skill.name ?? existing?.name ?? 'Untitled',
	});
}

/** App results: a successful `create_app` or `commit_app`. Reads and opens do not count. */
function extractFromAppsResult(tc: ArtifactToolCall, col: Collections): void {
	const app = getAppArtifactFromToolCall(tc);
	if (!app) return;
	recordProduced(col, { type: 'app', id: app.appId, name: app.name, projectId: app.projectId });
}

function removeDeletedMcpServer(col: Collections, serverId: string): void {
	col.deletedMcpServerIds.add(serverId);
	if (col.produced.get(serverId)?.type === 'mcp-server') {
		col.produced.delete(serverId);
		col.origins.delete(serverId);
	}
	col.mcpServersById.delete(serverId);
	for (const [key, entry] of col.byName) {
		if (entry.type === 'mcp-server' && entry.id === serverId) col.byName.delete(key);
	}
	for (const [key, entry] of col.linkableByName) {
		if (entry.type === 'mcp-server' && entry.id === serverId) col.linkableByName.delete(key);
	}
}

/** Custom MCP server results: list/get index by name; create and mutations produce the server artifact; deletes remove it. */
function extractFromCustomMcpServersResult(tc: ArtifactToolCall, col: Collections): void {
	for (const server of getMcpServerLookupEntriesFromToolCall(tc)) {
		if (col.deletedMcpServerIds.has(server.id)) continue;
		const entry: ResourceEntry = {
			type: 'mcp-server',
			id: server.id,
			name: server.name,
			...(server.projectId ? { projectId: server.projectId } : {}),
		};
		indexByName(col, entry);
		col.mcpServersById.set(server.id, entry);
	}
	const event = getMcpServerMutationEventFromToolCall(tc);
	if (!event) return;
	if (event.kind === 'deleted') {
		removeDeletedMcpServer(col, event.serverId);
		return;
	}
	if (col.deletedMcpServerIds.has(event.serverId)) return;
	const existing = col.produced.get(event.serverId);
	const known = col.mcpServersById.get(event.serverId);
	const existingName = existing && !existing.isFallbackName ? existing.name : undefined;
	const resolvedName = event.name ?? existingName ?? known?.name;
	const projectId = event.projectId ?? existing?.projectId ?? known?.projectId;
	recordProduced(
		col,
		{
			type: 'mcp-server',
			id: event.serverId,
			name: resolvedName ?? 'MCP server',
			...(!resolvedName ? { isFallbackName: true } : {}),
			...(projectId ? { projectId } : {}),
		},
		{ linkable: Boolean(resolvedName) },
	);
}

/** Batch data table results: every table the batch changed and kept. Deleted tables stay out. */
function extractFromDataTableBatch(tc: ArtifactToolCall, col: Collections): void {
	for (const table of getChangedDataTablesFromBatch(tc)) {
		recordProduced(col, { type: 'data-table', ...table });
	}
}

function extractFromToolCall(tc: ArtifactToolCall, col: Collections): void {
	extractFromAgentBuilderResult(tc, col);
	extractFromDataTableBatch(tc, col);
	extractFromSkillsResult(tc, col);
	extractFromAppsResult(tc, col);
	extractFromCustomMcpServersResult(tc, col);
	const isFormerWorkflowsCall = isFormerWorkflowsTool(tc.toolName);
	if (
		!isFormerWorkflowsCall &&
		!ARTIFACT_TOOLS.has(resolveBuilderToolName(tc.toolName, tc.args?.action))
	)
		return;
	if (!tc.result || typeof tc.result !== 'object') return;
	const result = tc.result as Record<string, unknown>;
	const isWorkflowRead = WORKFLOW_READ_TOOLS.has(
		resolveBuilderToolName(tc.toolName, tc.args?.action),
	);
	// A failed read can name a workflow that does not exist (e.g. a guessed id).
	const isFailedWorkflowRead =
		isWorkflowRead && (typeof result.error === 'string' || result.found === false);

	// --- Workflows --------------------------------------------------------
	// List result: { workflows: [{ id, name }, ...] } — index by name only.
	if (Array.isArray(result.workflows)) {
		for (const wf of result.workflows as Array<Record<string, unknown>>) {
			const entry = entryFromListItem('workflow', wf);
			if (entry) indexByName(col, entry);
		}
	}

	// workflow_builder_build_workflow / build-workflow-with-agent / submit-workflow:
	// { workflowId, workflowName? } — produced. Patch calls may omit the name,
	// so fall back to the existing entry before regressing to 'Untitled'.
	// A failed build still names its target workflow and the unsaved name, so
	// skip it to keep the existing entry as it was.
	// Reads such as get_workflow_as_code also return { workflowId, name }. A versioned
	// get_workflow read returns the version's label as `name`, so it is skipped.
	if (typeof result.workflowId === 'string' && result.success !== false && !isFailedWorkflowRead) {
		const existing = col.produced.get(result.workflowId);
		const name =
			optionalString(result.workflowName) ??
			optionalString(tc.args?.name) ??
			(result.versionId === undefined ? optionalString(result.name) : undefined) ??
			existing?.name ??
			'Untitled';
		recordProduced(col, { type: 'workflow', id: result.workflowId, name });
	}

	if (
		(WORKFLOW_MUTATING_TOOLS.has(resolveBuilderToolName(tc.toolName, tc.args?.action)) ||
			(isFormerWorkflowsCall && tc.args?.action === 'update')) &&
		result.success === true &&
		typeof tc.args?.workflowId === 'string'
	) {
		const workflowId = tc.args.workflowId;
		const existing = col.produced.get(workflowId);
		const name =
			optionalString(result.workflowName) ??
			optionalString(tc.args.name) ??
			existing?.name ??
			'Untitled';
		recordProduced(col, { type: 'workflow', id: workflowId, name });
	}

	// A `get_workflow` result, and historical workflows action=get-json events, return
	// the workflow document itself, not under a `workflow` key. A large workflow comes
	// back with a `structure` summary in place of `nodes`.
	if (
		(isFormerWorkflowsCall || isWorkflowRead) &&
		!isFailedWorkflowRead &&
		(Array.isArray(result.nodes) || result.structure !== undefined)
	) {
		const entry = entryFromListItem('workflow', result);
		if (entry) recordProduced(col, entry);
	}

	// Single workflow object: { workflow: { id, name, ... } } — produced.
	if (result.workflow && typeof result.workflow === 'object') {
		const obj = result.workflow as Record<string, unknown>;
		if (typeof obj.id === 'string') {
			const existing = col.produced.get(obj.id);
			const name = optionalString(obj.name) ?? existing?.name ?? 'Untitled';
			const entry: ResourceEntry = { type: 'workflow', id: obj.id, name };
			const createdAt = optionalString(obj.createdAt);
			const updatedAt = optionalString(obj.updatedAt);
			const projectId = optionalString(obj.projectId);
			if (createdAt !== undefined) entry.createdAt = createdAt;
			if (updatedAt !== undefined) entry.updatedAt = updatedAt;
			if (projectId !== undefined) entry.projectId = projectId;
			recordProduced(col, entry);
		}
	}

	// --- Agents ------------------------------------------------------------
	// agent_builder_build_agent (threads from before the builder ran inline):
	// { agentId, agentName? } — produced. Follow-up calls may omit
	// the name, so fall back to the existing entry before regressing to
	// 'Untitled'. recordProduced's merge keeps the projectId of an earlier entry.
	if (
		tc.toolName === AGENT_BUILDER_TOOL_NAMES.BUILD_AGENT &&
		typeof result.agentId === 'string' &&
		(result.agentChange === 'created' ||
			result.agentChange === 'updated' ||
			result.agentChange === undefined)
	) {
		const existing = col.produced.get(result.agentId);
		recordProduced(col, {
			type: 'agent',
			id: result.agentId,
			name: optionalString(result.agentName) ?? existing?.name ?? 'Untitled',
		});
	}

	// --- Credentials -----------------------------------------------------
	// Credentials never show in the panel; only needed for name linking.
	if (Array.isArray(result.credentials)) {
		for (const cred of result.credentials as Array<Record<string, unknown>>) {
			const entry = entryFromListItem('credential', cred);
			if (entry) indexByName(col, entry);
		}
	}

	// --- Data tables -----------------------------------------------------
	// List results — index by name only.
	if (Array.isArray(result.tables)) {
		for (const table of result.tables as Array<Record<string, unknown>>) {
			const entry = entryFromListItem('data-table', table);
			if (entry) indexByName(col, entry);
		}
	}
	if (Array.isArray(result.dataTables)) {
		for (const table of result.dataTables as Array<Record<string, unknown>>) {
			const entry = entryFromListItem('data-table', table);
			if (entry) indexByName(col, entry);
		}
	}

	// Singular data table (e.g. data-tables action=create) — produced.
	if (result.table && typeof result.table === 'object') {
		const obj = result.table as Record<string, unknown>;
		if (typeof obj.id === 'string') {
			const existing = col.produced.get(obj.id);
			const name = optionalString(obj.name) ?? existing?.name ?? obj.id;
			const entry: ResourceEntry = { type: 'data-table', id: obj.id, name };
			const createdAt = optionalString(obj.createdAt);
			const updatedAt = optionalString(obj.updatedAt);
			const projectId = optionalString(obj.projectId);
			if (createdAt !== undefined) entry.createdAt = createdAt;
			if (updatedAt !== undefined) entry.updatedAt = updatedAt;
			if (projectId !== undefined) entry.projectId = projectId;
			recordProduced(col, entry);
		}
	}

	// Data table metadata results (schema/query and row mutations):
	// { dataTableId, projectId, tableName? | dataTableName? } — produced.
	// Preserves an existing name if the result doesn't carry a name.
	if (typeof result.dataTableId === 'string' && typeof result.projectId === 'string') {
		const existing = col.produced.get(result.dataTableId);
		const name =
			optionalString(result.tableName) ??
			optionalString(result.dataTableName) ??
			existing?.name ??
			result.dataTableId;
		const isReadOnlyLookup = isDataTableReadCall(tc);
		recordProduced(
			col,
			{
				type: 'data-table',
				id: result.dataTableId,
				name,
				projectId: result.projectId,
			},
			{ linkable: !isReadOnlyLookup },
		);
	}
}

function collectFromToolCalls(turn: ArtifactTurn, col: Collections): void {
	for (const tc of turn.toolCalls) {
		col.intake = toolCallOrigin(tc);
		extractFromToolCall(tc, col);
	}
}

/**
 * Whether the agent built, changed or opened an artifact in this turn, which is
 * what the artifacts panel lists. Resources that the user attached to a
 * message do not count: the agent did not produce them.
 */
export function turnHasArtifact(turn: ArtifactTurn): boolean {
	const col: Collections = {
		produced: new Map(),
		byName: new Map(),
		linkableByName: new Map(),
		origins: new Map(),
		intake: 'attached',
		agentNames: new Map(),
		mcpServersById: new Map(),
		deletedMcpServerIds: new Set(),
	};
	collectFromToolCalls(turn, col);
	return col.produced.size > 0;
}

/**
 * Register resource attachments on a (user) message as produced artifacts —
 * e.g. the editor hand-off attaches the current workflow or agent, which then
 * shows as an artifact tab even before the agent acts on it.
 */
function collectFromAttachments(turn: ArtifactTurn, col: Collections): void {
	for (const attachment of turn.attachments ?? []) {
		if (attachment.type === 'workflow') {
			recordProduced(col, {
				type: 'workflow',
				id: attachment.id,
				name: attachment.name ?? 'Untitled',
			});
		} else if (attachment.type === 'agent') {
			recordProduced(
				col,
				{
					type: 'agent',
					id: attachment.id,
					name: attachment.name ?? 'Untitled',
					projectId: attachment.projectId,
					...(attachment.pending ? { pending: true } : {}),
				},
				{ linkable: !attachment.pending },
			);
		} else if (attachment.type === 'nodes') {
			const workflowName = optionalString(attachment.workflowName);
			if (!workflowName) continue;
			recordProduced(col, {
				type: 'workflow',
				id: attachment.workflowId,
				name: workflowName,
			});
		}
	}
}

function enrichAgentFromBuilderTarget(
	col: Collections,
	target: AgentBuilderTargetMetadata | undefined,
): void {
	if (!target) return;
	const existing = col.produced.get(target.agentId);
	if (existing && existing.type !== 'agent') return;
	// The metadata name lags behind the events during a run, so a name that an
	// earlier event carried is stale. A name no event carried is a rename the
	// user saved in the agent builder, which only the metadata records. The
	// 'Untitled' placeholder is not a real name.
	const eventName =
		existing && !existing.pending && existing.name !== 'Untitled' ? existing.name : undefined;
	const isUserRename =
		target.name !== undefined &&
		eventName !== undefined &&
		!col.agentNames.get(target.agentId)?.has(target.name);
	recordProduced(
		col,
		{
			type: 'agent',
			id: target.agentId,
			name: (isUserRename ? target.name : eventName) ?? target.name ?? 'Untitled',
			projectId: target.projectId,
		},
		{ linkable: existing !== undefined },
	);
}

function enrichWorkflowNames(
	col: Collections,
	workflowNameLookup: (id: string) => string | undefined,
): void {
	for (const entry of col.produced.values()) {
		if (entry.type !== 'workflow') continue;
		const storeName = workflowNameLookup(entry.id);
		if (storeName && storeName !== entry.name) {
			const previousKey = entry.name.toLowerCase();
			const wasLinkable = col.linkableByName.get(previousKey)?.id === entry.id;
			col.byName.delete(previousKey);
			col.linkableByName.delete(previousKey);
			entry.name = storeName;
			col.byName.set(storeName.toLowerCase(), entry);
			if (wasLinkable) col.linkableByName.set(storeName.toLowerCase(), entry);
		}
	}
}

/**
 * Surface a workflow the editor handed off before any message carries it, so
 * the canvas tab opens on arrival. Skipped once a message attachment (or any
 * other producer) already knows this id.
 */
function enrichWorkflowFromPendingAttachment(
	col: Collections,
	pending: InstanceAiWorkflowAttachment | undefined,
): void {
	if (!pending) return;
	if (col.produced.has(pending.id)) return;

	recordProduced(
		col,
		{
			type: 'workflow',
			id: pending.id,
			name: optionalString(pending.name) ?? 'Untitled',
		},
		{ linkable: true },
	);
}

function enrichAppsFromTargets(col: Collections, targets: readonly InstanceAiAppTarget[]): void {
	for (const target of targets) {
		const existing = col.produced.get(target.appId);
		if (existing && existing.type !== 'app') continue;
		recordProduced(
			col,
			{
				type: 'app',
				id: target.appId,
				name: existing?.name ?? target.name ?? 'App',
				projectId: target.projectId,
			},
			{ linkable: existing !== undefined },
		);
	}
}

function enrichMcpServerFromTarget(
	col: Collections,
	target: InstanceAiMcpServerTarget | undefined,
): void {
	if (!target || col.deletedMcpServerIds.has(target.serverId)) return;
	const existing = col.produced.get(target.serverId);
	if (existing && existing.type !== 'mcp-server') return;
	const known = col.mcpServersById.get(target.serverId);
	const existingName = existing && !existing.isFallbackName ? existing.name : undefined;
	const resolvedName = existingName ?? known?.name ?? target.name;
	recordProduced(
		col,
		{
			type: 'mcp-server',
			id: target.serverId,
			name: resolvedName ?? 'MCP server',
			...(!resolvedName ? { isFallbackName: true } : {}),
			projectId: existing?.projectId ?? target.projectId,
		},
		{ linkable: Boolean(resolvedName) },
	);
}

/**
 * Surface a new-agent artifact the user opened but has not configured yet, so
 * the panel can show it before any agent row exists.
 *
 * Skipped once anything else knows this id — a bound target, or a builder event
 * — because that means the agent was persisted and the marker is only still
 * there because the thread-metadata API can merge keys but not delete them.
 */
function enrichAgentFromPendingTarget(
	col: Collections,
	pending: PendingAgentTargetMetadata | undefined,
	boundTarget: AgentBuilderTargetMetadata | undefined,
): void {
	if (!pending) return;
	if (boundTarget?.agentId === pending.agentId) return;
	if (col.produced.has(pending.agentId)) return;

	recordProduced(
		col,
		{
			type: 'agent',
			id: pending.agentId,
			name: pending.name,
			projectId: pending.projectId,
			pending: true,
		},
		// The placeholder name is generic, so linking it would rewrite ordinary
		// prose mentioning a new agent.
		{ linkable: false },
	);
}

// ---------------------------------------------------------------------------
// Composable
// ---------------------------------------------------------------------------

/** Thread state besides the messages that adds or enriches registry entries. */
export interface ResourceRegistrySources {
	workflowNameLookup?: (id: string) => string | undefined;
	archivedWorkflowIds?: () => ReadonlySet<string>;
	agentBuilderTarget?: () => AgentBuilderTargetMetadata | undefined;
	pendingAgentTarget?: () => PendingAgentTargetMetadata | undefined;
	pendingWorkflowAttachment?: () => InstanceAiWorkflowAttachment | undefined;
	agentBuilderTargets?: () => AgentBuilderTargetMetadata[];
	appTargets?: () => readonly InstanceAiAppTarget[];
	mcpServerTarget?: () => InstanceAiMcpServerTarget | undefined;
}

/**
 * Scans tool-call results in the conversation and returns two collections:
 *
 * - `producedArtifacts` (keyed by resource id) — things the agent built,
 *   submitted, created, or mutated. Powers the Artifacts panel and the
 *   canvas preview tabs. Repeated writes to the same resource update the
 *   existing entry instead of creating a duplicate.
 *
 * - `resourceNameIndex` (keyed by lowercased name) — every named resource
 *   seen in any tool call, including list results. Used for resource metadata
 *   lookups after explicit links have rendered.
 *
 * - `linkableResourceNameIndex` (keyed by lowercased name) — only resources
 *   produced or mutated by the agent. Used for markdown name→link replacement
 *   so passive list/search results cannot rewrite ordinary prose.
 *
 * - `producedArtifactOrigins` (keyed by resource id) — how each produced
 *   artifact first entered the thread. Sticky for the life of this registry:
 *   the `mentioned` origin that `seedArtifactOrigins` plants before a send
 *   survives the message attachment that then carries the mention, which
 *   would read as `attached`. A reload has only the messages, so an earlier
 *   mention then reads as `attached`.
 */
export function useResourceRegistry(
	turns: () => readonly ArtifactTurn[],
	{
		workflowNameLookup,
		archivedWorkflowIds,
		agentBuilderTarget,
		pendingAgentTarget,
		pendingWorkflowAttachment,
		agentBuilderTargets,
		appTargets,
		mcpServerTarget,
	}: ResourceRegistrySources = {},
) {
	// Long-lived reactive maps, reconciled in place: rebuilds that change
	// nothing trigger nothing.
	const producedArtifacts = reactive(new Map<string, ResourceEntry>());
	const resourceNameIndex = reactive(new Map<string, ResourceEntry>());
	const linkableResourceNameIndex = reactive(new Map<string, ResourceEntry>());
	const producedArtifactOrigins = reactive(new Map<string, ArtifactOrigin>());

	// Derived from `turns` so every state-arrival path (hydration, run-sync
	// replacement, rollback, reset) self-heals on the next derivation. Must
	// stay a watch: the handler reads the target maps, so a watchEffect would
	// re-trigger itself.
	watch(
		(): Collections => {
			const col: Collections = {
				produced: new Map<string, ResourceEntry>(),
				byName: new Map<string, ResourceEntry>(),
				linkableByName: new Map<string, ResourceEntry>(),
				origins: new Map<string, ArtifactOrigin>(),
				intake: 'attached',
				agentNames: new Map<string, Set<string>>(),
				mcpServersById: new Map<string, ResourceEntry>(),
				deletedMcpServerIds: new Set<string>(),
			};

			// Turns run in order, and the user's attachments precede the agent's
			// work, so the first record of an id is its origin. Each tool call
			// sets its own intake.
			for (const turn of turns()) {
				col.intake = 'attached';
				collectFromAttachments(turn, col);
				collectFromToolCalls(turn, col);
			}
			col.intake = 'attached';
			const boundTarget = agentBuilderTarget?.();
			enrichAgentFromBuilderTarget(col, boundTarget);
			for (const target of agentBuilderTargets?.() ?? []) {
				const existing = col.produced.get(target.agentId);
				if (existing?.type === 'agent' && !existing.pending) {
					recordProduced(col, { ...existing, projectId: target.projectId }, { linkable: false });
				}
			}
			enrichAgentFromPendingTarget(col, pendingAgentTarget?.(), boundTarget);
			enrichWorkflowFromPendingAttachment(col, pendingWorkflowAttachment?.());
			enrichAppsFromTargets(col, appTargets?.() ?? []);
			enrichMcpServerFromTarget(col, mcpServerTarget?.());

			if (workflowNameLookup) {
				enrichWorkflowNames(col, workflowNameLookup);
			}

			const archived = archivedWorkflowIds?.();
			if (archived && archived.size > 0) {
				for (const entry of col.produced.values()) {
					if (entry.type === 'workflow' && archived.has(entry.id)) {
						entry.archived = true;
					}
				}
			}

			return col;
		},
		(col) => {
			reconcileMap(producedArtifacts, col.produced);
			reconcileMap(resourceNameIndex, col.byName);
			reconcileMap(linkableResourceNameIndex, col.linkableByName);
			reconcileOrigins(producedArtifactOrigins, col.origins);
		},
		{ immediate: true },
	);

	function seedArtifactOrigins(ids: Iterable<string>, origin: ArtifactOrigin): void {
		for (const id of ids) {
			if (!producedArtifactOrigins.has(id)) producedArtifactOrigins.set(id, origin);
		}
	}

	return {
		producedArtifacts,
		resourceNameIndex,
		linkableResourceNameIndex,
		producedArtifactOrigins,
		seedArtifactOrigins,
	};
}

/**
 * Forget artifacts that left the thread and adopt the origin of new ones. An
 * artifact already known keeps its origin, whatever this pass derived: the
 * `mentioned` origin seeded before a send stays, while the message attachment
 * that carries the mention would read as `attached`.
 */
function reconcileOrigins(
	target: Map<string, ArtifactOrigin>,
	next: Map<string, ArtifactOrigin>,
): void {
	for (const key of [...target.keys()]) {
		if (!next.has(key)) target.delete(key);
	}
	for (const [key, origin] of next) {
		if (!target.has(key)) target.set(key, origin);
	}
}

/** Sync `target` to `next` with minimal writes — unchanged entries trigger no subscribers. */
function reconcileMap(target: Map<string, ResourceEntry>, next: Map<string, ResourceEntry>): void {
	for (const key of [...target.keys()]) {
		if (!next.has(key)) target.delete(key);
	}
	for (const [key, entry] of next) {
		const existing = target.get(key);
		if (existing) {
			reconcileEntryFields(existing, entry);
		} else {
			// A copy: the name index and the produced map can hold the same entry, and
			// an in-place sync of a stale name key must not rename the produced artifact.
			target.set(key, { ...entry });
		}
	}
}

/**
 * Per-field sync: `Object.assign` writes through the proxy (equal values
 * trigger nothing), the sweep deletes fields the new entry no longer carries.
 */
function reconcileEntryFields(
	existing: Record<string, unknown>,
	next: Record<string, unknown>,
): void {
	for (const key of Object.keys(existing)) {
		if (!(key in next)) Reflect.deleteProperty(existing, key);
	}
	Object.assign(existing, next);
}
