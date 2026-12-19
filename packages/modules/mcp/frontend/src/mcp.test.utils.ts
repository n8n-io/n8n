import type { OAuthClientResponseDto } from '@n8n/api-types';

export const createOAuthClient = (
	overrides: Partial<OAuthClientResponseDto> = {},
): OAuthClientResponseDto => ({
	id: 'client-1',
	name: 'Test Client',
	createdAt: '2025-09-09T14:14:04.155Z',
	updatedAt: '2025-09-09T14:14:04.155Z',
	redirectUris: [],
	grantTypes: ['authorization_code'],
	tokenEndpointAuthMethod: 'client_secret_basic',
	grantedAt: new Date('2025-09-09T14:14:04.155Z').getTime(),
	scopes: ['workflow:read', 'execution:read'],
	lastUsedAt: null,
	...overrides,
});
