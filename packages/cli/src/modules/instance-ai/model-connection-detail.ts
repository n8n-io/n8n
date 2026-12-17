/** The value of the Vertex `project` field that means "read the project ID field". */
const GOOGLE_VERTEX_CUSTOM_PROJECT = '__custom__';

function readText(data: Record<string, unknown>, field: string): string | null {
	const value = data[field];
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readHost(data: Record<string, unknown>, field: string): string | null {
	const value = readText(data, field);
	if (!value) return null;
	try {
		return new URL(value).host || null;
	} catch {
		return null;
	}
}

/**
 * A value that is not a secret and tells model connections of one type apart:
 * the host of the endpoint, the region, or the project ID.
 */
export function modelConnectionDetail(type: string, data: Record<string, unknown>): string | null {
	switch (type) {
		case 'azureOpenAiApi':
		case 'azureEntraCognitiveServicesOAuth2Api':
			return readHost(data, 'foundryEndpoint');
		case 'customModelEndpointApi':
		case 'openAiApi':
		case 'anthropicApi':
			return readHost(data, 'url');
		case 'aws':
		case 'awsAssumeRole':
			return readText(data, 'region');
		case 'googleVertexAiApi': {
			const project = readText(data, 'project');
			return (
				readText(data, 'projectId') ?? (project === GOOGLE_VERTEX_CUSTOM_PROJECT ? null : project)
			);
		}
		default:
			return null;
	}
}
