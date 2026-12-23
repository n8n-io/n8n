import type {
	AgentCallerWorkflowsResponse,
	AgentTaskCancellationState,
	AgentTestRunCommitActionResult,
	AgentTestRunCommitResponse,
} from '@n8n/api-types';
import type {
	AgentHitlChannelDescriptor,
	AgentHitlOptionsPage,
	AgentHitlOptionsQuery,
	AgentPlanSnapshotDto,
	AgentKnowledgeCollectionDto,
	AgentApproval,
	AgentBudgetSpend,
	AgentBackgroundJobsResponse,
	CloudBrowserLiveView,
	CloudBrowserLoginToSave,
	CloudBrowserReturnControlResponse,
	AgentCapabilitySummary,
	AgentChatListItem,
	AgentChatModelNode,
	AgentChatListResponse,
	AgentChatMessagesResponse,
	AgentSessionFilesResponse,
	GenerateAgentTestScenariosDto,
	GenerateAgentTestScenariosResponse,
	SystemAgentThreadSummary,
	SystemAgentThreadsResponse,
	AgentChatQueueResponse,
	AgentChatQueueUpdateDto,
	AgentChatQueueSteerDto,
	AgentChatQueueReorderDto,
	AgentChatResumeDto,
	AgentConfigMutationResponse,
	AgentConfigResponse,
	AgentConfigValidationResponse,
	AgentDisconnectIntegrationResponse,
	AgentMemoryEntriesPageDto,
	AgentMemorySourceFacetsDto,
	AgentIntegrationConnectResponse,
	AgentIntegrationStatusResponse,
	AgentIntegrationAccountResponse,
	AgentWebhookUrlResponse,
	AgentWhatsAppVerifyTokenResponse,
	AgentJsonVectorStoreConfig,
	AgentN8nChatAgentDetails,
	AgentN8nChatThreadSummary,
	AgentN8nChatThreadsResponse,
	AgentSkill,
	AgentSkillAvailability,
	SkillTelemetryContext,
	AgentsSettingsDto,
	AgentSkillMutationResponse,
	AgentSkillWorkflowAccessResponse,
	AgentTaskConfig,
	AgentTaskDto,
	AgentTestRunResetResponse,
	AgentTestWorldLookupResponse,
	AgentTestWorldOptionsRequestDto,
	AgentTestWorldResourceLocatorRequestDto,
	AgentTestWorldResourceMapperFieldsRequestDto,
	AgentTestRunToolsResponse,
	AgentIntegrationSettings,
	AgentCatalogModel,
	AgentProviderModelsResponse,
	AgentVersionListItemDto,
	UpdateAgentVersionDto,
	PublishAgentDto,
	AgentPublishHistoryItemDto,
	ChatIntegrationDescriptor,
	SkillDetail,
	SkillListItem,
	SkillListResponse,
	SkillCreateMethod,
	SkillNewNameQueryDto,
	SkillNewNameResponse,
	SkillVersionDetail,
	SkillVersionSummary,
	ListAgentMemoryEntriesQueryDto,
	VectorStoreTestResult,
} from '@n8n/api-types';
import { getFullApiResponse, makeRestApiRequest, request } from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { isRecord } from '@n8n/utils/is-record';
import { UnexpectedError } from '@n8n/errors';
import type {
	INodeListSearchResult,
	INodePropertyOptions,
	ResourceMapperFields,
} from 'n8n-workflow';
import type { AgentListItem } from '../agent.types';
import type {
	AgentCreationResource,
	AgentResource,
	AgentJsonConfig,
	CustomToolEntry,
} from '../types';

export async function getAgentsSettings(context: IRestApiContext): Promise<AgentsSettingsDto> {
	return await makeRestApiRequest(context, 'GET', '/agents/settings');
}

export async function updateAgentsSettings(
	context: IRestApiContext,
	settings: AgentsSettingsDto,
): Promise<AgentsSettingsDto> {
	return await makeRestApiRequest(context, 'PUT', '/agents/settings', settings);
}

/**
 * Which chat backend a request targets. `'chat'` (default) is the agent
 * builder's draft/test chat; `'n8n-chat'` is the published n8n Chat channel;
 * `'system'` is the chat of a code-defined system agent, such as the n8n
 * Assistant (see `useAgentChatStream`'s `capabilities` for the differences
 * between channels).
 */
export type AgentChatChannel = 'chat' | 'n8n-chat' | 'system';

/**
 * Relative path for a chat route: `/projects/<projectId>/agents/v2/<agentId>/<channel>`,
 * or `/agents/system/<agentId>/chat` on the system channel. A system thread keeps
 * its own project, so the system path has no project.
 * Use this for every `makeRestApiRequest` call — it prepends `context.baseUrl` itself,
 * so passing an already-absolute URL there doubles it (e.g. `/rest/rest/...`).
 */
export const agentChatPath = (
	projectId: string,
	agentId: string,
	channel: AgentChatChannel = 'chat',
): string =>
	channel === 'system'
		? `/agents/system/${encodeURIComponent(agentId)}/chat`
		: `/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/${channel}`;

/**
 * Absolute URL for a chat route on either channel. Only for callers that need a full
 * URL themselves — a `fetch()` call, or a download/`<img>` URL — never pass this to
 * `makeRestApiRequest`, which prepends `context.baseUrl` on its own.
 */
export const agentChatBaseUrl = (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	channel: AgentChatChannel = 'chat',
): string => `${context.baseUrl}${agentChatPath(projectId, agentId, channel)}`;

export type ListAgentsSortBy =
	| 'name:asc'
	| 'name:desc'
	| 'createdAt:asc'
	| 'createdAt:desc'
	| 'updatedAt:asc'
	| 'updatedAt:desc';

export type ListAgentsOptions = {
	offset?: number;
	limit?: number;
	sortBy?: ListAgentsSortBy;
	filter?: {
		query?: string;
		ids?: string[];
		availableInMCP?: boolean;
		includeArchived?: boolean;
		parentFolderId?: string | null;
		includeDescendants?: boolean;
	};
};

const AGENTS_LIST_PAGE_SIZE = 250;

export const listAgentsPage = async (
	context: IRestApiContext,
	projectId: string,
	options: ListAgentsOptions,
): Promise<{ count: number; data: AgentListItem[] }> => {
	return await getFullApiResponse<AgentListItem[]>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2`,
		options,
	);
};

export const listAgentsPageGlobal = async (
	context: IRestApiContext,
	options: ListAgentsOptions,
): Promise<{ count: number; data: AgentListItem[] }> => {
	return await getFullApiResponse<AgentListItem[]>(context, 'GET', '/agents/v2', options);
};

/** One agent as the n8n Chat page needs it (see the backend route's doc for why `getAgent` won't do). */
export const getN8nChatAgent = async (
	context: IRestApiContext,
	agentId: string,
): Promise<AgentN8nChatAgentDetails> => {
	return await makeRestApiRequest<AgentN8nChatAgentDetails>(
		context,
		'GET',
		`/agents/v2/n8n-chat/agents/${encodeURIComponent(agentId)}`,
	);
};

/** Ranks by the requesting user's own n8n Chat usage, then newest created. */
export type N8nChatAgentsSortBy = 'usage:desc';

export type ListN8nChatAgentsOptions = {
	query?: string;
	offset?: number;
	limit?: number;
	sortBy?: N8nChatAgentsSortBy;
};

/**
 * Agents available to chat with over n8n Chat — the n8n Chat page's agent library.
 * Trims `query` and omits it when blank — the only place that does, so callers
 * can pass the raw search input straight through.
 */
export const listN8nChatAgents = async (
	context: IRestApiContext,
	options: ListN8nChatAgentsOptions,
): Promise<AgentChatListResponse> => {
	const { query, offset, limit, sortBy } = options;
	const trimmedQuery = query?.trim();
	return await getFullApiResponse<AgentChatListItem[]>(context, 'GET', '/agents/v2', {
		filter: { availableInChat: true, ...(trimmedQuery ? { query: trimmedQuery } : {}) },
		offset,
		limit,
		sortBy,
	});
};

/** Options for {@link listN8nChatThreads}. Pass the previous page's `nextCursor` unchanged. */
export type ListN8nChatThreadsOptions = {
	limit: number;
	cursor?: string;
	/** Filters threads to one agent. */
	agentId?: string;
	/** Case-insensitive title search. */
	search?: string;
};

/** Narrows the raw response body — `request` returns `unknown`, and this avoids an `as` cast. */
function isN8nChatThreadsResponse(body: unknown): body is AgentN8nChatThreadsResponse {
	return (
		isRecord(body) &&
		Array.isArray(body.data) &&
		(body.nextCursor === null || typeof body.nextCursor === 'string')
	);
}

/**
 * The user's own n8n Chat threads across every agent they can reach, newest first.
 * The controller writes `{ data, nextCursor }` directly, without the usual `data`-key
 * envelope — `makeRestApiRequest` would unwrap `data` and drop `nextCursor`, so this
 * reads the full response instead (same reasoning as `evaluation.api.ts`'s raw `request` calls).
 */
export const listN8nChatThreads = async (
	context: IRestApiContext,
	options: ListN8nChatThreadsOptions,
): Promise<AgentN8nChatThreadsResponse> => {
	const response: unknown = await request({
		method: 'GET',
		baseURL: context.baseUrl,
		endpoint: '/agents/v2/n8n-chat/threads',
		headers: { 'push-ref': context.pushRef },
		data: {
			limit: options.limit,
			cursor: options.cursor,
			agentId: options.agentId,
			search: options.search,
		},
	});
	if (!isN8nChatThreadsResponse(response)) {
		throw new UnexpectedError('Unexpected n8n Chat threads response shape');
	}
	return response;
};

/** One of the user's own n8n Chat threads, for the chat page to read a title outside the recent-threads page. */
export const getN8nChatThread = async (
	context: IRestApiContext,
	threadId: string,
): Promise<AgentN8nChatThreadSummary> => {
	return await makeRestApiRequest<AgentN8nChatThreadSummary>(
		context,
		'GET',
		`/agents/v2/n8n-chat/threads/${encodeURIComponent(threadId)}`,
	);
};

/** Deletes one of the user's own n8n Chat threads. */
export const deleteN8nChatThread = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
): Promise<{ success: true }> => {
	return await makeRestApiRequest<{ success: true }>(
		context,
		'DELETE',
		`${agentChatPath(projectId, agentId, 'n8n-chat')}/${encodeURIComponent(threadId)}`,
	);
};

export const listAgents = async (
	context: IRestApiContext,
	projectId: string,
): Promise<AgentListItem[]> => {
	const agents: AgentListItem[] = [];
	let total = 0;

	do {
		const { count, data } = await listAgentsPage(context, projectId, {
			offset: agents.length,
			limit: AGENTS_LIST_PAGE_SIZE,
		});
		agents.push(...data);
		total = count;

		if (data.length === 0) break;
	} while (agents.length < total);

	return agents;
};

export const getAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentResource> => {
	return await makeRestApiRequest<AgentResource>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}`,
	);
};

export const createAgent = async (
	context: IRestApiContext,
	projectId: string,
	name: string,
	/** Creates the agent under an already-minted id, so a surface that referenced
	 *  it while unsaved keeps pointing at the same agent. Pass `schema`/`tools`/
	 *  `skills` to seed a full agent in a duplicate operation). */
	options: {
		id?: string;
		parentFolderId?: string | null;
		config?: AgentJsonConfig;
		schema?: AgentJsonConfig;
		tools?: Record<string, CustomToolEntry>;
		skills?: Record<string, AgentSkill>;
	} = {},
): Promise<AgentCreationResource> => {
	return await makeRestApiRequest<AgentCreationResource>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2`,
		{
			name,
			...(options.parentFolderId !== undefined ? { parentFolderId: options.parentFolderId } : {}),
			...(options.config ? { config: options.config } : {}),
			...(options.id ? { id: options.id } : {}),
			...(options.schema ? { schema: options.schema } : {}),
			...(options.tools ? { tools: options.tools } : {}),
			...(options.skills ? { skills: options.skills } : {}),
		},
	);
};

export const duplicateAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	name: string,
): Promise<AgentResource> => {
	const agent = await getAgent(context, projectId, agentId);
	if (!agent.config) {
		throw new UnexpectedError('Agent has no JSON config yet.');
	}
	// Task bodies live in a separate table we don't copy, so drop the refs —
	// otherwise the clone carries dangling task ids and cannot be published.
	// Channels are copied without their credential: the claim check ignores
	// publish state, so keeping the source's credentialId would 409 at publish
	// time (and break the source's channel). Blank to drafts so the builder
	// opens the copy with a "connect a channel" chip instead.
	const { tasks: _tasks, integrations: sourceIntegrations, ...rest } = agent.config;
	const draftIntegrations = (sourceIntegrations ?? []).map((integration) =>
		integration.type === 'n8n_chat' ? integration : { ...integration, credentialId: '' },
	);
	return await createAgent(context, projectId, name, {
		parentFolderId: agent.parentFolderId,
		schema: { ...rest, name, integrations: draftIntegrations },
		tools: agent.tools,
		skills: agent.skills,
	});
};

export const moveAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	parentFolderId: string | null,
): Promise<void> => {
	await makeRestApiRequest(context, 'PATCH', `/projects/${projectId}/agents/v2/${agentId}/move`, {
		parentFolderId,
	});
};

/** Turns the collection of one agent's traces on or off. */
export const setAgentTraceCollection = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	collectTraces: boolean,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'PATCH',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/trace-collection`,
		{ collectTraces },
	);
};

export const deleteAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<void> => {
	await makeRestApiRequest(context, 'DELETE', `/projects/${projectId}/agents/v2/${agentId}`);
};

export type AgentMemorySourceSelection = Pick<
	ListAgentMemoryEntriesQueryDto,
	'source' | 'sourceFacet' | 'sourceFacetId'
>;

export const listAgentMemoryEntries = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	options: { limit: number; cursor?: string } & AgentMemorySourceSelection,
): Promise<AgentMemoryEntriesPageDto> => {
	return await makeRestApiRequest<AgentMemoryEntriesPageDto>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/memory-entries`,
		options,
	);
};

export const getAgentMemorySourceFacets = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentMemorySourceFacetsDto> => {
	return await makeRestApiRequest<AgentMemorySourceFacetsDto>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/memory-entries/facets`,
	);
};

export const deleteAgentMemoryEntry = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	entryId: string,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'DELETE',
		`/projects/${projectId}/agents/v2/${agentId}/memory-entries/${entryId}`,
	);
};

export const deleteAgentMemoryCapture = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	captureId: string,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'DELETE',
		`/projects/${projectId}/agents/v2/${agentId}/memory-captures/${captureId}`,
	);
};

/** `replaces` swaps a same-type channel in the same request instead of a follow-up disconnect. */
export interface ConnectIntegrationOptions {
	replaces?: { credentialId: string };
	/** Channel actions that need approval before they run. */
	approval?: AgentApproval;
}

export const connectIntegration = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	type: string,
	credentialId: string,
	settings?: AgentIntegrationSettings,
	options?: ConnectIntegrationOptions,
): Promise<AgentIntegrationConnectResponse> => {
	return await makeRestApiRequest<AgentIntegrationConnectResponse>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/integrations/connect`,
		{
			type,
			credentialId,
			...(settings ? { settings } : {}),
			...(options?.replaces ? { replaces: options.replaces } : {}),
			...(options?.approval ? { approval: options.approval } : {}),
		},
	);
};

export const disconnectIntegration = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	type: string,
	credentialId: string,
	deleteExternalResource?: boolean,
): Promise<AgentDisconnectIntegrationResponse> => {
	return await makeRestApiRequest<AgentDisconnectIntegrationResponse>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/integrations/disconnect`,
		{ type, credentialId, deleteExternalResource },
	);
};

export const getIntegrationStatus = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentIntegrationStatusResponse> => {
	return await makeRestApiRequest<AgentIntegrationStatusResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/integrations/status`,
	);
};

export const getIntegrationAccount = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	type: string,
): Promise<AgentIntegrationAccountResponse> => {
	return await makeRestApiRequest<AgentIntegrationAccountResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/integrations/${encodeURIComponent(type)}/account`,
	);
};

export const getAgentWebhookUrl = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentWebhookUrlResponse> => {
	return await makeRestApiRequest<AgentWebhookUrlResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/integrations/webhook/url`,
	);
};

export const getWhatsAppVerifyToken = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentWhatsAppVerifyTokenResponse> => {
	return await makeRestApiRequest<AgentWhatsAppVerifyTokenResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/integrations/whatsapp/verify-token`,
	);
};

export const getAgentTasks = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentTaskDto[]> => {
	return await makeRestApiRequest<AgentTaskDto[]>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/tasks`,
	);
};

export const getAgentWorkflowCallers = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentCallerWorkflowsResponse> => {
	return await makeRestApiRequest<AgentCallerWorkflowsResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/workflows`,
	);
};

export const createAgentTask = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	payload: AgentTaskConfig & { enabled?: boolean },
): Promise<AgentTaskDto> => {
	return await makeRestApiRequest<AgentTaskDto>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/tasks`,
		payload,
	);
};

export const updateAgentTask = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	taskId: string,
	payload: Partial<AgentTaskConfig>,
): Promise<AgentTaskDto> => {
	return await makeRestApiRequest<AgentTaskDto>(
		context,
		'PATCH',
		`/projects/${projectId}/agents/v2/${agentId}/tasks/${taskId}`,
		payload,
	);
};

export const deleteAgentTask = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	taskId: string,
): Promise<{ success: true }> => {
	return await makeRestApiRequest<{ success: true }>(
		context,
		'DELETE',
		`/projects/${projectId}/agents/v2/${agentId}/tasks/${taskId}`,
	);
};

export const runAgentTask = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	taskId: string,
): Promise<{ success: true }> => {
	return await makeRestApiRequest<{ success: true }>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/tasks/${taskId}/run`,
	);
};

/** The collections that the agent's project can use, each marked as added to this agent or not. */
export const listAgentKnowledgeCollections = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentKnowledgeCollectionDto[]> => {
	return await makeRestApiRequest<AgentKnowledgeCollectionDto[]>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/knowledge-collections`,
	);
};

export const addAgentKnowledgeCollection = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	collectionId: string,
): Promise<{ success: true }> => {
	return await makeRestApiRequest<{ success: true }>(
		context,
		'PUT',
		`/projects/${projectId}/agents/v2/${agentId}/knowledge-collections/${collectionId}`,
	);
};

export const removeAgentKnowledgeCollection = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	collectionId: string,
): Promise<{ success: true }> => {
	return await makeRestApiRequest<{ success: true }>(
		context,
		'DELETE',
		`/projects/${projectId}/agents/v2/${agentId}/knowledge-collections/${collectionId}`,
	);
};

export type ModelInfo = AgentCatalogModel;

export interface ProviderInfo {
	id: string;
	name: string;
	models: Record<string, ModelInfo>;
}

export type ProviderCatalog = Record<string, ProviderInfo>;

export const getModelCatalog = async (
	context: IRestApiContext,
	projectId: string,
): Promise<ProviderCatalog> => {
	return await makeRestApiRequest<ProviderCatalog>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/catalog/models`,
	);
};

export const getProviderModels = async (
	context: IRestApiContext,
	projectId: string,
	provider: string,
	credentialId?: string,
): Promise<AgentProviderModelsResponse> => {
	return await makeRestApiRequest<AgentProviderModelsResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/catalog/models/${provider}`,
		credentialId ? { credentialId } : undefined,
	);
};

export const getChatModelNodes = async (
	context: IRestApiContext,
	projectId: string,
): Promise<AgentChatModelNode[]> => {
	return await makeRestApiRequest<AgentChatModelNode[]>(
		context,
		'GET',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/catalog/chat-model-nodes`,
	);
};

export const publishAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	versionId?: string,
	metadata?: UpdateAgentVersionDto,
	draft?: PublishAgentDto['draft'],
): Promise<AgentResource> => {
	return await makeRestApiRequest<AgentResource>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/publish`,
		{ versionId, ...metadata, draft },
	);
};

export const unpublishAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentResource> => {
	return await makeRestApiRequest<AgentResource>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/unpublish`,
	);
};

export const archiveAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentResource> => {
	return await makeRestApiRequest<AgentResource>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/archive`,
	);
};

export const unarchiveAgent = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentResource> => {
	return await makeRestApiRequest<AgentResource>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/unarchive`,
	);
};

export const revertAgentToPublished = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentResource> => {
	return await makeRestApiRequest<AgentResource>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/revert-to-published`,
	);
};

export const revertAgentToVersion = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	versionId: string,
): Promise<AgentResource> => {
	return await makeRestApiRequest<AgentResource>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/revert-to-version`,
		{ versionId },
	);
};

export const getAgentVersion = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	versionId: string,
): Promise<AgentVersionListItemDto> =>
	await makeRestApiRequest(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/versions/${versionId}`,
	);

export const updateAgentVersion = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	versionId: string,
	metadata: UpdateAgentVersionDto,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'PATCH',
		`/projects/${projectId}/agents/v2/${agentId}/versions/${versionId}`,
		metadata,
	);
};

export const listAgentVersions = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	params: { take: number; skip: number },
): Promise<AgentVersionListItemDto[]> => {
	return await makeRestApiRequest<AgentVersionListItemDto[]>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/versions`,
		params,
	);
};

export const listAgentPublishHistory = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	params: { take: number; skip: number },
): Promise<AgentPublishHistoryItemDto[]> =>
	await makeRestApiRequest<AgentPublishHistoryItemDto[]>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/publish-history`,
		params,
	);

export const getAgentBudgetSpend = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentBudgetSpend> => {
	return await makeRestApiRequest<AgentBudgetSpend>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/budget`,
	);
};

export const getAgentConfig = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentConfigResponse> => {
	return await makeRestApiRequest<AgentConfigResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/config`,
	);
};

/**
 * Static, authoritative readiness check for the current draft. Never
 * performs live/network validation — safe to call frequently. The publish
 * endpoint re-checks this independently, so this is purely for UI feedback
 * (disabled Publish tooltip, invalid capability chips).
 */
export const getAgentConfigValidation = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentConfigValidationResponse> => {
	return await makeRestApiRequest<AgentConfigValidationResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/validation`,
	);
};

export const getAgentCapabilitySummary = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentCapabilitySummary> => {
	return await makeRestApiRequest<AgentCapabilitySummary>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/summary`,
	);
};

export const updateAgentConfig = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	config: AgentJsonConfig,
	baseConfigHash: string | null,
): Promise<AgentConfigMutationResponse> => {
	return await makeRestApiRequest<AgentConfigMutationResponse>(
		context,
		'PUT',
		`/projects/${projectId}/agents/v2/${agentId}/config`,
		{ config, baseConfigHash },
	);
};

export const createAgentSkill = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	skill: AgentSkill,
	availableTo?: AgentSkillAvailability,
	method?: SkillCreateMethod,
	telemetry?: SkillTelemetryContext,
): Promise<AgentSkillMutationResponse> => {
	return await makeRestApiRequest<AgentSkillMutationResponse>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/${agentId}/skills`,
		{
			...skill,
			...(availableTo ? { availableTo } : {}),
			...(method ? { method } : {}),
			...(telemetry ? { telemetry } : {}),
		},
	);
};

export const getAgentSkillWorkflowAccess = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	skillId: string,
): Promise<AgentSkillWorkflowAccessResponse> => {
	return await makeRestApiRequest<AgentSkillWorkflowAccessResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/skill-workflow-access/${skillId}`,
	);
};

export const updateAgentSkill = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	skillId: string,
	updates: Partial<AgentSkill>,
	baseSkillHash?: string,
	availableTo?: AgentSkillAvailability,
): Promise<AgentSkillMutationResponse> => {
	return await makeRestApiRequest<AgentSkillMutationResponse>(
		context,
		'PATCH',
		`/projects/${projectId}/agents/v2/${agentId}/skills/${skillId}`,
		{ ...updates, baseSkillHash, ...(availableTo ? { availableTo } : {}) },
	);
};

export const listAttachableSkills = async (
	context: IRestApiContext,
	agentId: string,
): Promise<SkillListItem[]> => {
	const { data } = await makeRestApiRequest<SkillListResponse>(context, 'GET', '/skills', {
		attachableTo: agentId,
	});
	const targetRank = (skill: SkillListItem) => (skill.scope === 'instance' ? 1 : 0);
	const byTargetThenName = (left: SkillListItem, right: SkillListItem) =>
		targetRank(left) - targetRank(right) || left.name.localeCompare(right.name);
	return data.sort(byTargetThenName);
};

export const getSkillDetail = async (
	context: IRestApiContext,
	skillId: string,
): Promise<SkillDetail> => {
	return await makeRestApiRequest<SkillDetail>(context, 'GET', `/skills/${skillId}`);
};

/** Every saved version of a skill, newest first. */
export const listSkillVersions = async (
	context: IRestApiContext,
	skillId: string,
): Promise<SkillVersionSummary[]> => {
	return await makeRestApiRequest<SkillVersionSummary[]>(
		context,
		'GET',
		`/skills/${skillId}/versions`,
	);
};

/** One saved version of a skill, with its content. */
export const getSkillVersion = async (
	context: IRestApiContext,
	skillId: string,
	version: number,
): Promise<SkillVersionDetail> => {
	return await makeRestApiRequest<SkillVersionDetail>(
		context,
		'GET',
		`/skills/${skillId}/versions/${version}`,
	);
};

/** A name like `name` that no skill in the scope has yet, such as "New skill 2". */
export const getNewSkillName = async (
	context: IRestApiContext,
	query: SkillNewNameQueryDto,
): Promise<string> => {
	const { name } = await makeRestApiRequest<SkillNewNameResponse>(
		context,
		'GET',
		'/skills/new-name',
		query,
	);
	return name;
};

export const getAgentBackgroundJobs = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<AgentBackgroundJobsResponse> => {
	return await makeRestApiRequest<AgentBackgroundJobsResponse>(
		context,
		'GET',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/background-tasks`,
	);
};

export const resumeAgentBackgroundJob = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	payload: AgentChatResumeDto,
	channel: AgentChatChannel = 'chat',
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'POST',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/background-tasks/resume`,
		payload,
	);
};

export const stopAgentBackgroundJobs = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<AgentBackgroundJobsResponse> => {
	return await makeRestApiRequest<AgentBackgroundJobsResponse>(
		context,
		'POST',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/background-tasks/stop`,
	);
};

export const cancelAgentChatWakeups = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<AgentBackgroundJobsResponse> => {
	return await makeRestApiRequest<AgentBackgroundJobsResponse>(
		context,
		'POST',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/wakeups/cancel`,
	);
};

/** The live view of the cloud browser of a system agent's background job. */
export const getSystemAgentBackgroundJobLiveView = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
	jobId: string,
): Promise<CloudBrowserLiveView> => {
	return await makeRestApiRequest<CloudBrowserLiveView>(
		context,
		'GET',
		`${agentChatPath('', agentId, 'system')}/${encodeURIComponent(threadId)}/background-tasks/${encodeURIComponent(jobId)}/cloud-browser-live-view`,
	);
};

/** Give the user control of the cloud browser of a system agent's background job. */
export const takeSystemAgentBackgroundJobBrowserControl = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
	jobId: string,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'POST',
		`${agentChatPath('', agentId, 'system')}/${encodeURIComponent(threadId)}/background-tasks/${encodeURIComponent(jobId)}/cloud-browser/take-control`,
	);
};

/**
 * Give control of the cloud browser of a system agent's background job back to the agent, with
 * the user's note. With `shouldSaveLogin`, the login that the user made is saved when the session
 * ends, if the session can save it. `false` says that the user skipped the offer to save it.
 */
export const returnSystemAgentBackgroundJobBrowserControl = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
	jobId: string,
	{ note, shouldSaveLogin }: { note?: string; shouldSaveLogin?: boolean } = {},
): Promise<CloudBrowserReturnControlResponse> => {
	return await makeRestApiRequest<CloudBrowserReturnControlResponse>(
		context,
		'POST',
		`${agentChatPath('', agentId, 'system')}/${encodeURIComponent(threadId)}/background-tasks/${encodeURIComponent(jobId)}/cloud-browser/return-control`,
		{
			...(note && { note }),
			...(shouldSaveLogin !== undefined && { shouldSaveLogin }),
		},
	);
};

/** The login that the user can save in the cloud browser of a system agent's background job. */
export const getSystemAgentBackgroundJobLoginToSave = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
	jobId: string,
): Promise<CloudBrowserLoginToSave> => {
	return await makeRestApiRequest<CloudBrowserLoginToSave>(
		context,
		'GET',
		`${agentChatPath('', agentId, 'system')}/${encodeURIComponent(threadId)}/background-tasks/${encodeURIComponent(jobId)}/cloud-browser/login-to-save`,
	);
};

/** Cancel one background job of a system agent's thread, for example a browser task. */
export const cancelSystemAgentBackgroundJob = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
	jobId: string,
): Promise<AgentBackgroundJobsResponse> => {
	return await makeRestApiRequest<AgentBackgroundJobsResponse>(
		context,
		'POST',
		`${agentChatPath('', agentId, 'system')}/${encodeURIComponent(threadId)}/background-tasks/${encodeURIComponent(jobId)}/cancel`,
	);
};

export const getAgentChatQueue = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<AgentChatQueueResponse> => {
	return await makeRestApiRequest(
		context,
		'GET',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/queue`,
	);
};

export const updateAgentQueuedMessage = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	queueId: string,
	payload: AgentChatQueueUpdateDto,
	channel: AgentChatChannel = 'chat',
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'PATCH',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(queueId)}`,
		payload,
	);
};

export const reorderAgentQueuedMessage = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	queueId: string,
	payload: AgentChatQueueReorderDto,
	channel: AgentChatChannel = 'chat',
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'POST',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(queueId)}/reorder`,
		payload,
	);
};

export const removeAgentQueuedMessage = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	queueId: string,
	channel: AgentChatChannel = 'chat',
): Promise<{ removed: boolean }> => {
	return await makeRestApiRequest(
		context,
		'DELETE',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(queueId)}`,
	);
};

export const steerAgentQueuedMessage = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	queueId: string,
	payload: AgentChatQueueSteerDto,
	channel: AgentChatChannel = 'chat',
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'POST',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/queue/${encodeURIComponent(queueId)}/steer`,
		payload,
	);
};

/**
 * The messages of a chat thread. Without `page`, the response holds the whole
 * thread. With `page`, it holds the newest `limit` turns before `cursor`.
 */
export const getChatMessages = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
	page?: { limit: number; cursor?: string },
): Promise<AgentChatMessagesResponse> => {
	const path = `${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/messages`;
	if (!page) return await makeRestApiRequest<AgentChatMessagesResponse>(context, 'GET', path);
	return await makeRestApiRequest<AgentChatMessagesResponse>(context, 'GET', path, {
		limit: String(page.limit),
		...(page.cursor !== undefined ? { cursor: page.cursor } : {}),
	});
};

/** One of the user's own threads with a system agent. Rejects with a 404 for any other thread. */
export const getSystemAgentThread = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
): Promise<SystemAgentThreadSummary> =>
	await makeRestApiRequest<SystemAgentThreadSummary>(
		context,
		'GET',
		`/agents/system/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}`,
	);

/** One page of the user's own threads with a system agent, newest first. */
export const listSystemAgentThreads = async (
	context: IRestApiContext,
	agentId: string,
	options: { limit: number; cursor?: string; search?: string },
): Promise<SystemAgentThreadsResponse> =>
	await makeRestApiRequest<SystemAgentThreadsResponse>(
		context,
		'GET',
		`/agents/system/${encodeURIComponent(agentId)}/threads`,
		{
			limit: options.limit,
			...(options.cursor ? { cursor: options.cursor } : {}),
			...(options.search ? { search: options.search } : {}),
		},
	);

/** Renames one of the user's own threads with a system agent. */
export const renameSystemAgentThread = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
	title: string,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'PATCH',
		`/agents/system/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}`,
		{ title },
	);
};

/** Deletes one of the user's own threads with a system agent. */
export const deleteSystemAgentThread = async (
	context: IRestApiContext,
	agentId: string,
	threadId: string,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'DELETE',
		`${agentChatPath('', agentId, 'system')}/${encodeURIComponent(threadId)}`,
	);
};

/** Files of a preview, n8n Chat or system agent session, for the session files list. */
export const getSessionFiles = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<AgentSessionFilesResponse> =>
	await makeRestApiRequest<AgentSessionFilesResponse>(
		context,
		'GET',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/files`,
	);

/**
 * Builds the download/thumbnail URL for a chat attachment on either channel.
 * Give `threadId` for a sub-agent session: its files belong to the root agent.
 */
export const getChatAttachmentUrl = (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	attachmentId: string,
	channel: AgentChatChannel = 'chat',
	threadId?: string,
): string =>
	`${agentChatBaseUrl(context, projectId, agentId, channel)}/attachments/${encodeURIComponent(attachmentId)}${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ''}`;

export const getTestChatMessages = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentChatMessagesResponse> => {
	return await makeRestApiRequest<AgentChatMessagesResponse>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/chat/messages`,
	);
};

export const clearTestChatMessages = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'DELETE',
		`/projects/${projectId}/agents/v2/${agentId}/chat/messages`,
	);
};

export const getAgentTestRunTools = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentTestRunToolsResponse> => {
	return await makeRestApiRequest<AgentTestRunToolsResponse>(
		context,
		'GET',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/test-run/tools`,
	);
};

export const resetAgentTestRun = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	sessionId: string,
): Promise<AgentTestRunResetResponse> => {
	return await makeRestApiRequest<AgentTestRunResetResponse>(
		context,
		'POST',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/test-run/reset`,
		{ sessionId },
	);
};

/** The node setting lists that the world of a test chat answers, by the name of each route. */
interface AgentTestWorldLists {
	options: [AgentTestWorldOptionsRequestDto, INodePropertyOptions[]];
	'resource-locator-results': [AgentTestWorldResourceLocatorRequestDto, INodeListSearchResult];
	'resource-mapper-fields': [AgentTestWorldResourceMapperFieldsRequestDto, ResourceMapperFields];
}

export const getAgentTestWorldList = async <K extends keyof AgentTestWorldLists>(
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	list: K,
	payload: AgentTestWorldLists[K][0],
): Promise<AgentTestWorldLookupResponse<AgentTestWorldLists[K][1]>> => {
	return await makeRestApiRequest(
		context,
		'POST',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/test-run/node-parameters/${list}`,
		payload,
	);
};

export const generateAgentTestScenarios = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	payload: Partial<GenerateAgentTestScenariosDto> = {},
): Promise<GenerateAgentTestScenariosResponse> => {
	return await makeRestApiRequest<GenerateAgentTestScenariosResponse>(
		context,
		'POST',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/chat/test-scenarios`,
		payload,
	);
};

export const cancelAgentChatRun = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	runId: string,
	channel: AgentChatChannel = 'chat',
): Promise<{ cancelled: boolean }> => {
	return await makeRestApiRequest<{ cancelled: boolean }>(
		context,
		'DELETE',
		`${agentChatPath(projectId, agentId, channel)}/runs/${encodeURIComponent(runId)}`,
		{ scope: 'foreground' },
	);
};

export const cancelAgentChatExecution = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	executionId: string,
	channel: AgentChatChannel = 'chat',
): Promise<{ cancelRequested: boolean }> => {
	return await makeRestApiRequest(
		context,
		'DELETE',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/executions/${encodeURIComponent(executionId)}`,
		{ scope: 'foreground' },
	);
};

export const deleteCustomTool = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	toolId: string,
): Promise<void> => {
	await makeRestApiRequest(
		context,
		'DELETE',
		`/projects/${projectId}/agents/v2/${agentId}/tools/${toolId}`,
	);
};

export const testAgentVectorStore = async (
	context: IRestApiContext,
	projectId: string,
	vectorStore: AgentJsonVectorStoreConfig,
): Promise<VectorStoreTestResult> => {
	return await makeRestApiRequest<VectorStoreTestResult>(
		context,
		'POST',
		`/projects/${projectId}/agents/v2/vector-stores/test`,
		{ vectorStore },
	);
};

export const listAgentIntegrations = async (
	context: IRestApiContext,
	projectId: string,
): Promise<ChatIntegrationDescriptor[]> => {
	return await makeRestApiRequest<ChatIntegrationDescriptor[]>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/catalog/integrations`,
	);
};

export const getAgentWriteLock = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<{ clientId: string; userId: string } | null> => {
	return await makeRestApiRequest<{ clientId: string; userId: string } | null>(
		context,
		'GET',
		`/projects/${projectId}/agents/v2/${agentId}/collaboration/write-lock`,
	);
};

export async function getAgentHitlChannels(
	context: IRestApiContext,
	projectId: string,
	agentId: string,
): Promise<AgentHitlChannelDescriptor[]> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/hitl/channels`,
	);
}
export async function getAgentHitlChannelOptions(
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	query: AgentHitlOptionsQuery,
): Promise<AgentHitlOptionsPage> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/hitl/channel-options`,
		query,
	);
}

export async function getAgentSlackAccessOptions(
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	query: Pick<AgentHitlOptionsQuery, 'credentialId' | 'query' | 'cursor'>,
): Promise<AgentHitlOptionsPage> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/integrations/slack/access-options`,
		query,
	);
}

export const getAgentTaskCancellation = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<AgentTaskCancellationState | null> =>
	await makeRestApiRequest(
		context,
		'GET',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/task-cancellation`,
	);

export const getAgentPlan = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	threadId: string,
	channel: AgentChatChannel = 'chat',
): Promise<AgentPlanSnapshotDto | null> =>
	await makeRestApiRequest(
		context,
		'GET',
		`${agentChatPath(projectId, agentId, channel)}/${encodeURIComponent(threadId)}/plan`,
	);

/** One held action after its run in the real apps. */
export type AgentTestRunCommitResult = AgentTestRunCommitActionResult;
export type { AgentTestRunCommitResponse };

export const commitAgentTestRunActions = async (
	context: IRestApiContext,
	projectId: string,
	agentId: string,
	payload: { testChatId: string; actionIds: string[] },
): Promise<AgentTestRunCommitResponse> =>
	await makeRestApiRequest<AgentTestRunCommitResponse>(
		context,
		'POST',
		`/projects/${encodeURIComponent(projectId)}/agents/v2/${encodeURIComponent(agentId)}/test-run/commit`,
		payload,
	);
