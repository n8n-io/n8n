import type {
	AgentKnowledgeCollectionDto,
	CreateKnowledgeCollectionDto,
	KnowledgeCollectionAgentUsageDto,
	KnowledgeCollectionDto,
	KnowledgeCollectionFileDto,
	KnowledgeCollectionFileListResponse,
	KnowledgeCollectionListResponse,
	KnowledgeCollectionsSettingsDto,
	KnowledgeCollectionTransferPreviewDto,
	KnowledgeFileContentDto,
	UpdateKnowledgeCollectionDto,
} from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import type { IRestApiContext } from '@n8n/rest-api-client';

/** The collections of every project where the user can read agents, newest first. */
export async function fetchCollections(
	context: IRestApiContext,
): Promise<KnowledgeCollectionListResponse> {
	return await makeRestApiRequest<KnowledgeCollectionListResponse>(
		context,
		'GET',
		'/knowledge/collections',
	);
}

/** The collections that the project owns, by name, in the shape of an agent's list with none used. */
export async function fetchProjectCollections(
	context: IRestApiContext,
	projectId: string,
): Promise<AgentKnowledgeCollectionDto[]> {
	return await makeRestApiRequest<AgentKnowledgeCollectionDto[]>(
		context,
		'GET',
		`/projects/${projectId}/knowledge/collections`,
	);
}

/** How many collections the project owns. The server answers also when collections are off. */
export async function fetchProjectCollectionCount(
	context: IRestApiContext,
	projectId: string,
): Promise<number> {
	const { count } = await makeRestApiRequest<{ count: number }>(
		context,
		'GET',
		`/projects/${projectId}/knowledge/collections/count`,
	);

	return count;
}

export async function updateCollectionsSettings(
	context: IRestApiContext,
	payload: KnowledgeCollectionsSettingsDto,
): Promise<KnowledgeCollectionsSettingsDto> {
	return await makeRestApiRequest<KnowledgeCollectionsSettingsDto>(
		context,
		'PUT',
		'/knowledge/collections/settings',
		payload,
	);
}

export async function createCollection(
	context: IRestApiContext,
	projectId: string,
	payload: CreateKnowledgeCollectionDto,
): Promise<KnowledgeCollectionDto> {
	return await makeRestApiRequest<KnowledgeCollectionDto>(
		context,
		'POST',
		`/projects/${projectId}/knowledge/collections`,
		payload,
	);
}

/** A field that is not in the payload keeps its current value. */
export async function updateCollection(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
	payload: UpdateKnowledgeCollectionDto,
): Promise<KnowledgeCollectionDto> {
	return await makeRestApiRequest<KnowledgeCollectionDto>(
		context,
		'PATCH',
		`/projects/${projectId}/knowledge/collections/${collectionId}`,
		payload,
	);
}

export async function deleteCollection(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
): Promise<{ success: true }> {
	return await makeRestApiRequest<{ success: true }>(
		context,
		'DELETE',
		`/projects/${projectId}/knowledge/collections/${collectionId}`,
	);
}

export async function getCollectionTransferPreview(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
	destinationProjectId: string,
): Promise<KnowledgeCollectionTransferPreviewDto> {
	return await makeRestApiRequest<KnowledgeCollectionTransferPreviewDto>(
		context,
		'GET',
		`/projects/${projectId}/knowledge/collections/${collectionId}/transfer-preview`,
		{ destinationProjectId },
	);
}

export async function transferCollection(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
	destinationProjectId: string,
): Promise<KnowledgeCollectionDto> {
	return await makeRestApiRequest<KnowledgeCollectionDto>(
		context,
		'PUT',
		`/projects/${projectId}/knowledge/collections/${collectionId}/transfer`,
		{ destinationProjectId },
	);
}

export async function getCollection(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
): Promise<KnowledgeCollectionDto> {
	return await makeRestApiRequest<KnowledgeCollectionDto>(
		context,
		'GET',
		`/projects/${projectId}/knowledge/collections/${collectionId}`,
	);
}

export async function listCollectionFiles(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
): Promise<KnowledgeCollectionFileListResponse> {
	return await makeRestApiRequest<KnowledgeCollectionFileListResponse>(
		context,
		'GET',
		`/projects/${projectId}/knowledge/collections/${collectionId}/files`,
	);
}

export async function uploadCollectionFiles(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
	files: File[],
): Promise<KnowledgeCollectionFileDto[]> {
	const formData = new FormData();
	for (const file of files) {
		formData.append('files', file);
	}

	return await makeRestApiRequest<KnowledgeCollectionFileDto[]>(
		context,
		'POST',
		`/projects/${projectId}/knowledge/collections/${collectionId}/files`,
		formData,
	);
}

/** The new file gets a new id. */
export async function replaceCollectionFile(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
	fileId: string,
	file: File,
): Promise<KnowledgeCollectionFileDto> {
	const formData = new FormData();
	formData.append('files', file);

	return await makeRestApiRequest<KnowledgeCollectionFileDto>(
		context,
		'PUT',
		`/projects/${projectId}/knowledge/collections/${collectionId}/files/${fileId}`,
		formData,
	);
}

export async function getCollectionFileContent(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
	fileId: string,
): Promise<KnowledgeFileContentDto> {
	return await makeRestApiRequest<KnowledgeFileContentDto>(
		context,
		'GET',
		`/projects/${projectId}/knowledge/collections/${collectionId}/files/${fileId}/content`,
	);
}

export async function deleteCollectionFile(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
	fileId: string,
): Promise<void> {
	await makeRestApiRequest(
		context,
		'DELETE',
		`/projects/${projectId}/knowledge/collections/${collectionId}/files/${fileId}`,
	);
}

export async function listCollectionAgents(
	context: IRestApiContext,
	projectId: string,
	collectionId: string,
): Promise<KnowledgeCollectionAgentUsageDto[]> {
	return await makeRestApiRequest<KnowledgeCollectionAgentUsageDto[]>(
		context,
		'GET',
		`/projects/${projectId}/knowledge/collections/${collectionId}/agents`,
	);
}
