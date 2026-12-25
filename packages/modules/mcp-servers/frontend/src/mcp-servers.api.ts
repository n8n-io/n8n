import type {
	KnowledgeFileContentDto,
	McpServerFileDto,
	AddMcpServerAgentToolDto,
	AddMcpServerNodeToolDto,
	CreateMcpServerDto,
	DraftMcpServerAgentToolDto,
	McpServerAgentToolCandidate,
	McpServerBlockResponse,
	McpServerChangeset,
	McpServerConnectionsResponse,
	McpServerDetailResponse,
	McpServerListItem,
	McpServerPublishEventResponse,
	McpServerResponse,
	McpServerShare,
	McpServerShareClickClient,
	McpServerShareClickMethod,
	McpServerSharePublic,
	McpServerSkillCandidatesResponse,
	McpServerSlugAvailability,
	McpServerToolCallSortBy,
	McpServerToolCallSortDirection,
	McpServerToolCallsResponse,
	McpServerToolCallStatus,
	McpServerToolCandidate,
	McpServerToolDetailResponse,
	McpServerToolDraftField,
	McpServerToolDraftResponse,
	McpServerToolDraftSource,
	McpServerToolResponse,
	McpServerUrlTarget,
	McpServerUsage,
	McpServerUsageKind,
	McpServerVersionResponse,
	McpServerWorkflowToolDraftResponse,
	McpServersSettingsDto,
	NameMcpServerVersionDto,
	PublishMcpServerDto,
	RestoreMcpServerVersionDto,
	UpdateMcpServerDto,
	UpdateMcpServerNodeToolDto,
	UpdateMcpServerSettingsDto,
	UpdateMcpServerToolDto,
} from '@n8n/api-types';
import { makeRestApiRequest, type IRestApiContext } from '@n8n/rest-api-client';

const serverPath = (projectId: string, serverId: string) =>
	`/projects/${projectId}/mcp-servers/${serverId}`;

/** Without a project id, the servers of all projects in which the user can list servers. */
export async function listMcpServers(
	context: IRestApiContext,
	projectId?: string,
): Promise<McpServerListItem[]> {
	const endpoint = projectId ? `/projects/${projectId}/mcp-servers` : '/mcp-servers';
	return await makeRestApiRequest(context, 'GET', endpoint);
}

/** The servers whose draft or published version uses the workflow, agent, or skill. */
export async function getMcpServerUsage(
	context: IRestApiContext,
	kind: McpServerUsageKind,
	targetId: string,
): Promise<McpServerUsage> {
	return await makeRestApiRequest(context, 'GET', '/mcp-servers/used-by', { kind, targetId });
}

export async function getMcpServer(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<McpServerDetailResponse> {
	return await makeRestApiRequest(context, 'GET', serverPath(projectId, serverId));
}

export async function createMcpServer(
	context: IRestApiContext,
	projectId: string,
	body: CreateMcpServerDto,
): Promise<McpServerResponse> {
	return await makeRestApiRequest(context, 'POST', `/projects/${projectId}/mcp-servers`, body);
}

export async function checkMcpServerSlug(
	context: IRestApiContext,
	projectId: string,
	slug: string,
	serverId?: string,
): Promise<McpServerSlugAvailability> {
	const endpoint = serverId
		? `${serverPath(projectId, serverId)}/slug-available`
		: `/projects/${projectId}/mcp-servers/slug-available`;
	return await makeRestApiRequest(context, 'GET', endpoint, { slug });
}

export async function updateMcpServer(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	body: UpdateMcpServerDto,
): Promise<McpServerResponse> {
	return await makeRestApiRequest(
		context,
		'PATCH',
		`/projects/${projectId}/mcp-servers/${serverId}`,
		body,
	);
}

export async function deleteMcpServer(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', `/projects/${projectId}/mcp-servers/${serverId}`);
}

/** The difference between the draft and the published version, and what blocks a publish. */
export async function getMcpServerChangeset(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<McpServerChangeset> {
	return await makeRestApiRequest(context, 'GET', `${serverPath(projectId, serverId)}/changeset`);
}

/**
 * Publishes the draft. n8n answers 409 when the draft moved since `draftVersionId`, with the new
 * changeset in `meta.changeset`, and 422 when a blocker exists, with the blockers in `meta.blockers`.
 */
export async function publishMcpServer(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	body: PublishMcpServerDto,
): Promise<McpServerResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/publish`,
		body,
	);
}

export async function revertMcpServer(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	draftVersionId: string,
): Promise<McpServerResponse> {
	const query = new URLSearchParams({ draftVersionId });
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/revert?${query}`,
	);
}

export async function unpublishMcpServer(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<McpServerResponse> {
	return await makeRestApiRequest(context, 'POST', `${serverPath(projectId, serverId)}/unpublish`);
}

export async function listMcpServerVersions(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	offset: number,
): Promise<{ items: McpServerVersionResponse[]; total: number }> {
	return await makeRestApiRequest(context, 'GET', `${serverPath(projectId, serverId)}/versions`, {
		offset,
	});
}

export async function listMcpServerPublishEvents(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	offset: number,
): Promise<{ items: McpServerPublishEventResponse[]; total: number }> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${serverPath(projectId, serverId)}/publish-events`,
		{ offset },
	);
}

export async function nameMcpServerVersion(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	versionId: string,
	body: NameMcpServerVersionDto,
): Promise<void> {
	await makeRestApiRequest(
		context,
		'PATCH',
		`${serverPath(projectId, serverId)}/versions/${versionId}`,
		body,
	);
}

export async function restoreMcpServerVersion(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	versionId: string,
	body: RestoreMcpServerVersionDto,
): Promise<McpServerResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/versions/${versionId}/restore`,
		body,
	);
}

export async function listToolCandidates(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<McpServerToolCandidate[]> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${serverPath(projectId, serverId)}/tool-candidates`,
	);
}

export async function addWorkflowTools(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	workflowIds: string[],
	custom?: {
		toolName?: string;
		description?: string;
		draftSource?: McpServerToolDraftSource;
		inputDescriptions?: Record<string, string>;
	},
): Promise<McpServerToolResponse[]> {
	return await makeRestApiRequest(context, 'POST', `${serverPath(projectId, serverId)}/tools`, {
		workflowIds,
		...(custom?.toolName !== undefined ? { toolName: custom.toolName } : {}),
		...(custom?.description !== undefined ? { description: custom.description } : {}),
		...(custom?.draftSource !== undefined ? { draftSource: custom.draftSource } : {}),
		...(custom?.inputDescriptions !== undefined
			? { inputDescriptions: custom.inputDescriptions }
			: {}),
	});
}

/** Drafts the name, description, and input descriptions for a workflow in the add step. */
export async function draftWorkflowTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	body: {
		workflowId: string;
		field?: Exclude<McpServerToolDraftField, 'inputDescription'>;
		current?: { toolName: string; description: string };
	},
): Promise<McpServerWorkflowToolDraftResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/tool-draft`,
		body,
	);
}

export async function listAgentToolCandidates(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<McpServerAgentToolCandidate[]> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${serverPath(projectId, serverId)}/agent-candidates`,
	);
}

export async function addAgentTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	body: AddMcpServerAgentToolDto,
): Promise<McpServerToolResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/agent-tools`,
		body,
	);
}

export async function addNodeTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	body: AddMcpServerNodeToolDto,
): Promise<McpServerToolResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/node-tools`,
		body,
	);
}

export async function updateNodeTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	toolId: string,
	body: UpdateMcpServerNodeToolDto,
): Promise<McpServerToolResponse> {
	return await makeRestApiRequest(
		context,
		'PUT',
		`${serverPath(projectId, serverId)}/node-tools/${toolId}`,
		body,
	);
}

export async function draftAgentTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	body: DraftMcpServerAgentToolDto,
): Promise<McpServerWorkflowToolDraftResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/agent-tool-draft`,
		body,
	);
}

export async function getToolDetail(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	toolId: string,
): Promise<McpServerToolDetailResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${serverPath(projectId, serverId)}/tools/${toolId}`,
	);
}

export async function updateTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	toolId: string,
	changes: UpdateMcpServerToolDto,
): Promise<McpServerToolResponse> {
	return await makeRestApiRequest(
		context,
		'PATCH',
		`${serverPath(projectId, serverId)}/tools/${toolId}`,
		changes,
	);
}

/**
 * The skills of the project and the instance skills, in name order, at most 100. With `search`,
 * only the skills whose name or description contains the text.
 */
export async function listSkillCandidates(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	search?: string,
): Promise<McpServerSkillCandidatesResponse> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${serverPath(projectId, serverId)}/skill-candidates`,
		search ? { search } : undefined,
	);
}

export async function addSkills(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	skillIds: string[],
): Promise<McpServerToolResponse[]> {
	return await makeRestApiRequest(context, 'POST', `${serverPath(projectId, serverId)}/skills`, {
		skillIds,
	});
}

/** Removes a tool or a skill. */
export async function removeTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	toolId: string,
): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', `${serverPath(projectId, serverId)}/tools/${toolId}`);
}

/**
 * One model call. Without `field`, the draft writes the name, the description, and the input
 * descriptions, as after an add. `field: 'inputDescription'` needs `options.inputName`.
 */
export async function draftTool(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	toolId: string,
	field?: McpServerToolDraftField,
	options?: { persist?: boolean; inputName?: string },
): Promise<McpServerToolDraftResponse> {
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/tools/${toolId}/draft`,
		{
			...(field ? { field } : {}),
			...(options?.inputName !== undefined ? { inputName: options.inputName } : {}),
			...(options?.persist === false ? { persist: false } : {}),
		},
	);
}

/** The share page for a signed-in person. The tools come only when the person can connect. */
export async function getMcpServerShare(
	context: IRestApiContext,
	slug: string,
): Promise<McpServerShare> {
	return await makeRestApiRequest(context, 'GET', `/mcp-servers/share/${encodeURIComponent(slug)}`);
}

/** The share page with no sign-in. It never has the description or the tools. */
export async function getMcpServerPublicShare(
	context: IRestApiContext,
	slug: string,
): Promise<McpServerSharePublic> {
	return await makeRestApiRequest(
		context,
		'GET',
		`/mcp-servers/share/${encodeURIComponent(slug)}/public`,
	);
}

/** Records a client button click from a signed-out visitor on the share page. */
export async function trackMcpServerPublicShareClick(
	context: IRestApiContext,
	slug: string,
	body: { client: McpServerShareClickClient; method: McpServerShareClickMethod },
): Promise<void> {
	await makeRestApiRequest(
		context,
		'POST',
		`/mcp-servers/share/${encodeURIComponent(slug)}/public/click`,
		body,
	);
}

/** Each person and client that connected, and the blocked people. */
export async function listMcpServerConnections(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<McpServerConnectionsResponse> {
	return await makeRestApiRequest(context, 'GET', `${serverPath(projectId, serverId)}/connections`);
}

export async function updateMcpServerSettings(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	body: UpdateMcpServerSettingsDto,
): Promise<void> {
	await makeRestApiRequest(context, 'PATCH', `${serverPath(projectId, serverId)}/settings`, body);
}

/** All clients of the person lose access at once. */
export async function blockMcpServerUser(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	userId: string,
): Promise<McpServerBlockResponse> {
	return await makeRestApiRequest(context, 'POST', `${serverPath(projectId, serverId)}/blocks`, {
		userId,
	});
}

export async function restoreMcpServerUser(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	userId: string,
): Promise<void> {
	await makeRestApiRequest(
		context,
		'DELETE',
		`${serverPath(projectId, serverId)}/blocks/${userId}`,
	);
}

/** Only for a blocked person: deletes their connections and ends the block. */
export async function removeMcpServerUser(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	userId: string,
): Promise<void> {
	await makeRestApiRequest(
		context,
		'DELETE',
		`${serverPath(projectId, serverId)}/connections/${userId}`,
	);
}

export async function getMcpServersSettings(
	context: IRestApiContext,
): Promise<McpServersSettingsDto> {
	return await makeRestApiRequest(context, 'GET', '/mcp-servers/settings');
}

export async function updateMcpServersSettings(
	context: IRestApiContext,
	body: McpServersSettingsDto,
): Promise<McpServersSettingsDto> {
	return await makeRestApiRequest(context, 'PUT', '/mcp-servers/settings', body);
}

export interface ListMcpServerToolCallsParams {
	toolName?: string;
	userId?: string;
	status?: McpServerToolCallStatus;
	target?: McpServerUrlTarget;
	startedAfter?: string;
	startedBefore?: string;
	sortBy?: McpServerToolCallSortBy;
	sortDirection?: McpServerToolCallSortDirection;
	limit?: number;
	offset?: number;
}

/** Logged tool calls of a server, with optional filtering, sorting, and pagination. */
export async function listMcpServerToolCalls(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	params: ListMcpServerToolCallsParams = {},
): Promise<McpServerToolCallsResponse> {
	const query: Record<string, string | number> = {};
	if (params.toolName) query.toolName = params.toolName;
	if (params.userId) query.userId = params.userId;
	if (params.status) query.status = params.status;
	if (params.target) query.target = params.target;
	if (params.startedAfter) query.startedAfter = params.startedAfter;
	if (params.startedBefore) query.startedBefore = params.startedBefore;
	if (params.sortBy) query.sortBy = params.sortBy;
	if (params.sortDirection) query.sortDirection = params.sortDirection;
	if (params.limit !== undefined) query.limit = params.limit;
	if (params.offset !== undefined) query.offset = params.offset;
	return await makeRestApiRequest(
		context,
		'GET',
		`${serverPath(projectId, serverId)}/tool-calls`,
		query,
	);
}

/** The files that the server serves to AI clients. */
export async function listMcpServerFiles(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
): Promise<McpServerFileDto[]> {
	return await makeRestApiRequest(context, 'GET', `${serverPath(projectId, serverId)}/files`);
}

export async function uploadMcpServerFiles(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	files: File[],
): Promise<McpServerFileDto[]> {
	const formData = new FormData();
	for (const file of files) formData.append('files', file);
	return await makeRestApiRequest(
		context,
		'POST',
		`${serverPath(projectId, serverId)}/files`,
		formData,
	);
}

/** The stored text of a file. A PDF is its extracted text. */
export async function getMcpServerFileContent(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	fileId: string,
): Promise<KnowledgeFileContentDto & { file: McpServerFileDto }> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${serverPath(projectId, serverId)}/files/${encodeURIComponent(fileId)}/content`,
	);
}

export async function deleteMcpServerFile(
	context: IRestApiContext,
	projectId: string,
	serverId: string,
	fileId: string,
): Promise<void> {
	await makeRestApiRequest(
		context,
		'DELETE',
		`${serverPath(projectId, serverId)}/files/${encodeURIComponent(fileId)}`,
	);
}
