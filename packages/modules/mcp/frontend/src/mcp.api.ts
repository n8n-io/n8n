import type {
	FrontendModuleSettings,
	InstanceMcpClientStatsResponseDto,
	ListOAuthClientsResponseDto,
	DeleteOAuthClientResponseDto,
	McpClientConnectedPeriod,
	McpClientTypeFilter,
} from '@n8n/api-types';
import type { IRestApiContext } from '@n8n/rest-api-client';
import { makeRestApiRequest } from '@n8n/rest-api-client';

export type McpSettingsResponse = Omit<
	NonNullable<FrontendModuleSettings['mcp']>,
	'mcpManagedByEnv' | 'serverUrl'
>;

export async function updateMcpSettings(
	context: IRestApiContext,
	settings: Partial<
		Pick<McpSettingsResponse, 'mcpAccessEnabled' | 'preferencesEnabled' | 'skillsEnabled'>
	>,
): Promise<McpSettingsResponse> {
	return await makeRestApiRequest(context, 'PATCH', '/mcp/settings', settings);
}

export async function fetchApiKey(context: IRestApiContext): Promise<{ apiKey: string }> {
	return await makeRestApiRequest(context, 'GET', '/mcp/api-key');
}

export type McpKeyPreset = 'read-only' | 'build' | 'full';

export async function rotateApiKey(
	context: IRestApiContext,
	preset: McpKeyPreset,
): Promise<{ apiKey: string }> {
	return await makeRestApiRequest(context, 'POST', '/mcp/api-key/rotate', { preset });
}

export async function getAllowedRedirectUris(
	context: IRestApiContext,
): Promise<{ uris: string[] }> {
	return await makeRestApiRequest(context, 'GET', '/mcp/oauth/allowed-redirect-uris');
}

export async function updateAllowedRedirectUris(
	context: IRestApiContext,
	uris: string[],
): Promise<{ success: boolean }> {
	return await makeRestApiRequest(context, 'PATCH', '/mcp/oauth/allowed-redirect-uris', { uris });
}

export type FetchOAuthClientsOptions = {
	ownership?: 'mine' | 'all';
	skip?: number;
	take?: number;
	name?: string;
	ownerId?: string;
	type?: McpClientTypeFilter;
	connected?: McpClientConnectedPeriod;
};

export async function fetchOAuthClients(
	context: IRestApiContext,
	options: FetchOAuthClientsOptions = {},
): Promise<ListOAuthClientsResponseDto> {
	const params = Object.fromEntries(
		Object.entries(options).filter(([, value]) => value !== undefined),
	);
	return await makeRestApiRequest(
		context,
		'GET',
		'/mcp/oauth-clients',
		Object.keys(params).length > 0 ? params : undefined,
	);
}

export async function fetchInstanceMcpClientStats(
	context: IRestApiContext,
): Promise<InstanceMcpClientStatsResponseDto> {
	return await makeRestApiRequest(context, 'GET', '/mcp/oauth-clients/instance-stats');
}

export async function deleteOAuthClient(
	context: IRestApiContext,
	clientId: string,
	userId?: string,
): Promise<DeleteOAuthClientResponseDto> {
	return await makeRestApiRequest(
		context,
		'DELETE',
		`/mcp/oauth-clients/${encodeURIComponent(clientId)}`,
		userId ? { userId } : undefined,
	);
}
