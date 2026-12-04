import type {
	AgentDto,
	AuthStatusDto,
	CatalogDto,
	CompleteConnectLinkBody,
	CompleteConnectLinkResultDto,
	ConnectLinkDto,
	ConnectionDto,
	CreateConnectionBody,
	CreatedPersonalTokenDto,
	CreateN8nInstanceBody,
	CreatePersonalTokenBody,
	CreateRegistryBody,
	CredentialsBody,
	ImportResultDto,
	IntegrationDetailDto,
	IntegrationToolsDto,
	McpInfoDto,
	N8nCredentialDto,
	N8nInstanceDto,
	OAuthDecisionDto,
	OAuthRequestDto,
	PersonalTokenDto,
	RegistryEndpointDto,
	StartN8nInstanceOAuthBody,
	StartUpstreamOAuthBody,
	StartUpstreamOAuthResultDto,
	TestResultDto,
	ToolCallDto,
	UpdateConnectionBody,
	UpdateRegistryBody,
	UpdateToolSettingsBody,
	UpstreamMcpToolDto,
	UserDto,
} from '@n8n/connectors-manifest';

import { request } from './client';

export { ApiError, setUnauthorizedHandler } from './client';

const id = (value: string) => encodeURIComponent(value);

export const authApi = {
	status: async () => await request<AuthStatusDto>('GET', '/auth/status'),
	setup: async (body: CredentialsBody) => await request<UserDto>('POST', '/auth/setup', { body }),
	login: async (body: CredentialsBody) => await request<UserDto>('POST', '/auth/login', { body }),
	logout: async () => await request<undefined>('POST', '/auth/logout'),
};

export const registriesApi = {
	list: async () => await request<RegistryEndpointDto[]>('GET', '/registries'),
	create: async (body: CreateRegistryBody) =>
		await request<RegistryEndpointDto>('POST', '/registries', { body }),
	update: async (registryId: string, body: UpdateRegistryBody) =>
		await request<RegistryEndpointDto>('PATCH', `/registries/${id(registryId)}`, { body }),
	remove: async (registryId: string) =>
		await request<undefined>('DELETE', `/registries/${id(registryId)}`),
	refresh: async () => await request<RegistryEndpointDto[]>('POST', '/registries/refresh'),
};

export const catalogApi = {
	list: async () => await request<CatalogDto>('GET', '/catalog'),
	get: async (slug: string) => await request<IntegrationDetailDto>('GET', `/catalog/${id(slug)}`),
};

export const connectionsApi = {
	list: async () => await request<ConnectionDto[]>('GET', '/connections'),
	create: async (body: CreateConnectionBody) =>
		await request<ConnectionDto>('POST', '/connections', { body }),
	update: async (connectionId: string, body: UpdateConnectionBody) =>
		await request<ConnectionDto>('PATCH', `/connections/${id(connectionId)}`, { body }),
	remove: async (connectionId: string) =>
		await request<undefined>('DELETE', `/connections/${id(connectionId)}`),
	test: async (connectionId: string) =>
		await request<TestResultDto>('POST', `/connections/${id(connectionId)}/test`),
	mcpTools: async (connectionId: string) =>
		await request<UpstreamMcpToolDto[]>('GET', `/connections/${id(connectionId)}/mcp-tools`),
};

export const instancesApi = {
	list: async () => await request<N8nInstanceDto[]>('GET', '/n8n-instances'),
	create: async (body: CreateN8nInstanceBody) =>
		await request<N8nInstanceDto>('POST', '/n8n-instances', { body }),
	startOAuth: async (body: StartN8nInstanceOAuthBody) =>
		await request<StartUpstreamOAuthResultDto>('POST', '/n8n-instances/start-oauth', { body }),
	remove: async (instanceId: string) =>
		await request<undefined>('DELETE', `/n8n-instances/${id(instanceId)}`),
	test: async (instanceId: string) =>
		await request<TestResultDto>('POST', `/n8n-instances/${id(instanceId)}/test`),
	credentials: async (instanceId: string) =>
		await request<N8nCredentialDto[]>('GET', `/n8n-instances/${id(instanceId)}/credentials`),
	importCredentials: async (instanceId: string, credentialIds: string[]) =>
		await request<ImportResultDto>('POST', `/n8n-instances/${id(instanceId)}/import`, {
			body: { credentialIds },
		}),
};

export const toolsApi = {
	list: async (integrationSlug: string) =>
		await request<IntegrationToolsDto>('GET', '/tools', {
			query: { integration: integrationSlug },
		}),
	updateSettings: async (body: UpdateToolSettingsBody) =>
		await request<IntegrationToolsDto>('PUT', '/tools/settings', { body }),
};

export const connectLinksApi = {
	get: async (code: string) => await request<ConnectLinkDto>('GET', `/connect-links/${id(code)}`),
	complete: async (code: string, body: CompleteConnectLinkBody) =>
		await request<CompleteConnectLinkResultDto>('POST', `/connect-links/${id(code)}/complete`, {
			body,
		}),
};

export const upstreamOAuthApi = {
	start: async (body: StartUpstreamOAuthBody) =>
		await request<StartUpstreamOAuthResultDto>('POST', '/upstream-oauth/start', { body }),
};

export const mcpInfoApi = {
	get: async () => await request<McpInfoDto>('GET', '/mcp-info'),
};

export const oauthApi = {
	getRequest: async (requestId: string) =>
		await request<OAuthRequestDto>('GET', `/oauth/requests/${id(requestId)}`),
	approve: async (requestId: string) =>
		await request<OAuthDecisionDto>('POST', `/oauth/requests/${id(requestId)}/approve`),
	deny: async (requestId: string) =>
		await request<OAuthDecisionDto>('POST', `/oauth/requests/${id(requestId)}/deny`),
};

export const agentsApi = {
	list: async () => await request<AgentDto[]>('GET', '/agents'),
	revoke: async (clientId: string) => await request<undefined>('DELETE', `/agents/${id(clientId)}`),
};

export const personalTokensApi = {
	list: async () => await request<PersonalTokenDto[]>('GET', '/personal-tokens'),
	create: async (body: CreatePersonalTokenBody) =>
		await request<CreatedPersonalTokenDto>('POST', '/personal-tokens', { body }),
	revoke: async (tokenId: string) =>
		await request<undefined>('DELETE', `/personal-tokens/${id(tokenId)}`),
};

export const activityApi = {
	list: async (filters: { agent?: string; status?: ToolCallDto['status']; limit?: number }) =>
		await request<ToolCallDto[]>('GET', '/activity', { query: filters }),
};
