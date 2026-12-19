import type { Logger } from '@n8n/backend-common';
import { JwtService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import { ApiKey, type ApiKeyRepository, GLOBAL_MEMBER_ROLE, type User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { ApiKeyAuthStrategy } from '@/services/api-key-auth.strategy';
import { PublicApiKeyService } from '@/services/public-api-key.service';

import { McpServerApiKeyService } from '../mcp-api-key.service';
import { McpProtectedResource } from '../mcp-protected-resource';
import type { McpSettingsService } from '../mcp.settings.service';

function setup() {
	const logger = mock<Logger>();
	const jwt = new JwtService(
		mock(),
		mock<GlobalConfig>({ userManagement: { jwtSecret: 'test' } }),
		logger,
	);
	const user = mock<User>({ id: 'user', role: GLOBAL_MEMBER_ROLE, disabled: false });
	const record = Object.assign(new ApiKey(), {
		user,
		lastUsedAt: new Date(),
		scopes: ['workflow:read'],
	});
	const repository = mock<ApiKeyRepository>();
	repository.findOne.mockResolvedValue(record);
	const settings = mock<McpSettingsService>();
	settings.isEnabled.mockResolvedValue(true);
	const resource = new McpProtectedResource(mock(), settings, mock(), mock(), mock(), mock());
	resource.registerOperations([
		{ name: 'list_apps', scope: { editor: 'app:list' } },
		{ name: 'usage', scope: { editor: 'modelUsage:read' } },
	]);
	const service = new McpServerApiKeyService(
		repository,
		jwt,
		new ApiKeyAuthStrategy(repository, jwt, logger),
		new PublicApiKeyService(repository, jwt, mock(), logger),
		settings,
		resource,
	);
	return { jwt, service, repository, record, settings, user };
}

describe('McpServerApiKeyService', () => {
	it('rejects a previous generation key even if the record has scopes', async () => {
		const { service, jwt } = setup();
		const key = jwt.sign('mcpApiKey', { iss: 'n8n', sub: 'user' });
		expect(await service.authenticate(key)).toBeUndefined();
	});

	it.each([
		{ stored: [], expected: undefined },
		{ stored: ['user:delete'], expected: undefined },
		{ stored: ['workflow:read', 'user:delete'], expected: ['workflow:read'] },
	])(
		'only grants stored scopes still allowed by the role: $stored',
		async ({ stored, expected }) => {
			const { service, jwt, record } = setup();
			const key = jwt.sign('mcpApiKey', { iss: 'n8n:instance-mcp:v1', sub: 'user' });
			Object.assign(record, { scopes: stored });
			const result = await service.authenticate(key);
			expect(result?.scopes).toEqual(expected);
		},
	);

	it.each([
		{ claim: undefined, expected: [] },
		{ claim: 'app:list', expected: [] },
		{ claim: ['app:list', 'modelUsage:read', 'app:read'], expected: ['app:list'] },
	])(
		'limits editor access to the signed grant and current role: $claim',
		async ({ claim, expected }) => {
			const { service, jwt } = setup();
			const key = jwt.sign('mcpApiKey', {
				iss: 'n8n:instance-mcp:v1',
				sub: 'user',
				editorScopes: claim,
			});
			const result = await service.authenticate(key);
			expect(result?.scopes).toEqual(['workflow:read']);
			expect(result?.editorScopes).toEqual(expected);
		},
	);

	it('denies key access and rotation when instance MCP is off', async () => {
		const { service, jwt, settings, user } = setup();
		settings.isEnabled.mockResolvedValue(false);
		const key = jwt.sign('mcpApiKey', { iss: 'n8n:instance-mcp:v1', sub: 'user' });
		expect(await service.authenticate(key)).toBeUndefined();
		await expect(service.rotateApiKey(user)).rejects.toThrow('not enabled');
	});
});
