import type {
	CatalogSkillFileQueryDto,
	ListSkillSourcesQueryDto,
	MoveSkillSourceDto,
	DeleteSkillSourceQueryDto,
	SkillSourceMovePreview,
	AcceptSkillSourceUpdatesDto,
	ReviewSkillSourceUpdateQueryDto,
	SkillSourceUpdates,
	SkillUpdateReview,
	SkillUpdateCommit,
	SkillSourceAcceptResponse,
	ConnectSkillSourceDto,
	CreateSkillDto,
	DiscoverSkillSourceDto,
	SaveSkillDto,
	SkillAgentOption,
	SkillDetail,
	SkillListResponse,
	SkillNewNameResponse,
	SkillSaveResponse,
	SkillSortOption,
	SkillSourceCheckResponse,
	SkillSourceListItem,
	SkillSourceConnectResponse,
	SkillSourceCredentialOption,
	SkillSourceDiscovery,
	SkillSourceRepositoryList,
	SkillUserDto,
	ListSkillSourceCredentialsQueryDto,
	ListSkillSourceRepositoriesQueryDto,
	SkillSyncSettingsDto,
} from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';

const ENDPOINT = '/skills';
const SOURCES_ENDPOINT = '/skill-sources';

export async function getCatalogSkillFile(
	context: IRestApiContext,
	query: CatalogSkillFileQueryDto,
	projectId: string | null,
) {
	const endpoint = `${projectId ? `/projects/${encodeURIComponent(projectId)}` : ''}${SOURCES_ENDPOINT}/catalog/file`;
	return await makeRestApiRequest<string>(context, 'GET', endpoint, { ...query });
}

/** The request side of `ListSkillsQueryDto`, with numbers as the client holds them. */
export type SkillListQuery = {
	skip?: number;
	take?: number;
	search?: string;
	scope?: CreateSkillDto['scope'];
	projectId?: string;
	agentId?: string;
	createdById?: string;
	/** Comma-separated ids of the selected connected sources. */
	sourceIds?: string;
	sortBy?: SkillSortOption;
	/** `source` groups the synced skills under their source. */
	groupBy?: 'source';
	page?: number;
	focusSourceId?: string;
	/** Comma-separated ids of the sources that the user folded. */
	collapsedSourceIds?: string;
};

export async function getSkills(
	context: IRestApiContext,
	query: SkillListQuery = {},
): Promise<SkillListResponse> {
	return await makeRestApiRequest<SkillListResponse>(context, 'GET', ENDPOINT, { ...query });
}

/** The users who created a skill that the current user can see. */
export async function getSkillCreators(context: IRestApiContext): Promise<SkillUserDto[]> {
	return await makeRestApiRequest<SkillUserDto[]>(context, 'GET', `${ENDPOINT}/creators`);
}

/** The agents the current user can read, searched by name, for the agent filter. */
export async function getSkillAgents(
	context: IRestApiContext,
	query: { search?: string; take?: number } = {},
): Promise<SkillAgentOption[]> {
	return await makeRestApiRequest<SkillAgentOption[]>(context, 'GET', `${ENDPOINT}/agents`, {
		...query,
	});
}

/** A name that no skill in the scope has yet: the requested name, or the name with a number. */
export async function getNewSkillName(
	context: IRestApiContext,
	query: {
		scope: CreateSkillDto['scope'];
		projectId?: string;
		agentId?: string;
		name: string;
	},
): Promise<string> {
	const response = await makeRestApiRequest<SkillNewNameResponse>(
		context,
		'GET',
		`${ENDPOINT}/new-name`,
		{ ...query },
	);
	return response.name;
}

export async function getSkill(context: IRestApiContext, id: string): Promise<SkillDetail> {
	return await makeRestApiRequest<SkillDetail>(context, 'GET', `${ENDPOINT}/${id}`);
}

export async function createSkill(
	context: IRestApiContext,
	payload: CreateSkillDto,
): Promise<SkillDetail> {
	return await makeRestApiRequest<SkillDetail>(context, 'POST', ENDPOINT, payload);
}

/** Saves the next version. Answers `created: false` when the content matches the latest one. */
export async function saveSkill(
	context: IRestApiContext,
	id: string,
	payload: SaveSkillDto,
): Promise<SkillSaveResponse> {
	return await makeRestApiRequest<SkillSaveResponse>(
		context,
		'PATCH',
		`${ENDPOINT}/${id}`,
		payload,
	);
}

export async function deleteSkill(context: IRestApiContext, id: string): Promise<void> {
	await makeRestApiRequest(context, 'DELETE', `${ENDPOINT}/${id}`);
}

/** The scope of a source, as the credential and repository lists take it. */

/** The credentials that a source in the scope accepts and that the user can use. */
export async function getSkillSourceCredentials(
	context: IRestApiContext,
	query: ListSkillSourceCredentialsQueryDto,
): Promise<SkillSourceCredentialOption[]> {
	return await makeRestApiRequest<SkillSourceCredentialOption[]>(
		context,
		'GET',
		`${SOURCES_ENDPOINT}/credentials`,
		{ ...query },
	);
}

/** The repositories that a credential can read, for the owner and repository selects. */
export async function getSkillSourceRepositories(
	context: IRestApiContext,
	query: ListSkillSourceRepositoriesQueryDto,
): Promise<SkillSourceRepositoryList> {
	return await makeRestApiRequest<SkillSourceRepositoryList>(
		context,
		'GET',
		`${SOURCES_ENDPOINT}/repositories`,
		{ ...query },
	);
}

/** Reads a link, with a credential for a private one, and lists the skills in it. Writes nothing. */
export async function discoverSkillSource(
	context: IRestApiContext,
	payload: DiscoverSkillSourceDto,
): Promise<SkillSourceDiscovery> {
	return await makeRestApiRequest<SkillSourceDiscovery>(
		context,
		'POST',
		`${SOURCES_ENDPOINT}/discover`,
		payload,
	);
}

/** Connects the source in the scope and imports the picked skills as synced skills. */
export async function connectSkillSource(
	context: IRestApiContext,
	payload: ConnectSkillSourceDto,
): Promise<SkillSourceConnectResponse> {
	return await makeRestApiRequest<SkillSourceConnectResponse>(
		context,
		'POST',
		SOURCES_ENDPOINT,
		payload,
	);
}

/** The sources that the user can see, for their rows in the skills table. */
export async function listSkillSources(context: IRestApiContext, query?: ListSkillSourcesQueryDto) {
	return await makeRestApiRequest<SkillSourceListItem[]>(context, 'GET', SOURCES_ENDPOINT, {
		...query,
	});
}

/** Removes a source and optionally keeps its skills. */
export async function deleteSkillSource(
	context: IRestApiContext,
	sourceId: string,
	query?: DeleteSkillSourceQueryDto,
): Promise<void> {
	await makeRestApiRequest(
		context,
		'DELETE',
		`${SOURCES_ENDPOINT}/${sourceId}`,
		query && { ...query },
	);
}

function sourceCredentialEndpoint(source: Pick<SkillSourceListItem, 'id' | 'projectId'>) {
	return `${source.projectId ? `/projects/${source.projectId}` : ''}${SOURCES_ENDPOINT}/${source.id}`;
}

export async function getSkillSourceReplacementCredentials(
	context: IRestApiContext,
	source: Pick<SkillSourceListItem, 'id' | 'projectId'>,
): Promise<SkillSourceCredentialOption[]> {
	return await makeRestApiRequest(
		context,
		'GET',
		`${sourceCredentialEndpoint(source)}/credentials`,
	);
}

export async function replaceSkillSourceCredential(
	context: IRestApiContext,
	source: Pick<SkillSourceListItem, 'id' | 'projectId'>,
	credentialId: string,
): Promise<void> {
	await makeRestApiRequest(context, 'POST', `${sourceCredentialEndpoint(source)}/credential`, {
		credentialId,
	});
}

/** Check for updates on one source. */
export async function checkSkillSource(
	context: IRestApiContext,
	sourceId: string,
): Promise<SkillSourceCheckResponse> {
	return await makeRestApiRequest<SkillSourceCheckResponse>(
		context,
		'POST',
		`${SOURCES_ENDPOINT}/${sourceId}/check`,
	);
}

/** Stops syncing one skill: it keeps its versions and becomes a normal, editable skill. */
export async function stopSyncingSkill(context: IRestApiContext, skillId: string): Promise<void> {
	await makeRestApiRequest<{ ok: true }>(
		context,
		'POST',
		`${SOURCES_ENDPOINT}/skills/${skillId}/stop-syncing`,
	);
}

/** Local validation for a source scope change. */
export async function previewSkillSourceMove(
	context: IRestApiContext,
	sourceId: string,
	payload: MoveSkillSourceDto,
): Promise<SkillSourceMovePreview> {
	return await makeRestApiRequest<SkillSourceMovePreview>(
		context,
		'POST',
		`${SOURCES_ENDPOINT}/${sourceId}/move/preview`,
		payload,
	);
}

export async function moveSkillSource(
	context: IRestApiContext,
	sourceId: string,
	payload: MoveSkillSourceDto,
): Promise<void> {
	await makeRestApiRequest(context, 'POST', `${SOURCES_ENDPOINT}/${sourceId}/move`, payload);
}

export async function getSkillSourceUpdates(context: IRestApiContext, sourceId: string) {
	return await makeRestApiRequest<SkillSourceUpdates>(
		context,
		'GET',
		`${SOURCES_ENDPOINT}/${sourceId}/updates`,
	);
}

export async function getSkillSourceUpdate(
	context: IRestApiContext,
	sourceId: string,
	skillId: string,
	reviewed: ReviewSkillSourceUpdateQueryDto,
) {
	return await makeRestApiRequest<SkillUpdateReview>(
		context,
		'GET',
		`${SOURCES_ENDPOINT}/${sourceId}/updates/${skillId}`,
		{ ...reviewed },
	);
}

export async function getSkillSourceCommit(
	context: IRestApiContext,
	sourceId: string,
	revision: string,
) {
	return await makeRestApiRequest<SkillUpdateCommit>(
		context,
		'GET',
		`${SOURCES_ENDPOINT}/${sourceId}/commit`,
		{ revision },
	);
}

export async function acceptSkillSourceUpdates(
	context: IRestApiContext,
	sourceId: string,
	payload: AcceptSkillSourceUpdatesDto,
) {
	return await makeRestApiRequest<SkillSourceAcceptResponse>(
		context,
		'POST',
		`${SOURCES_ENDPOINT}/${sourceId}/updates/accept`,
		payload,
	);
}

export async function updateSkillSyncSettings(
	context: IRestApiContext,
	payload: SkillSyncSettingsDto,
): Promise<SkillSyncSettingsDto> {
	return await makeRestApiRequest<SkillSyncSettingsDto>(
		context,
		'PUT',
		'/skill-sync/settings',
		payload,
	);
}
