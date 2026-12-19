import { testDb } from '@n8n/backend-test-utils';
import { ApiKeyRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { getApiKeyScopesForRole } from '@n8n/permissions';

import { createOwnerWithApiKey } from '@test-integration/db/users';

import { McpServerApiKeyService } from '../mcp-api-key.service';
import { McpSettingsService } from '../mcp.settings.service';

describe('Instance MCP key rotation', () => {
	beforeAll(async () => {
		await testDb.init();
		await Container.get(McpSettingsService).setEnabled(true);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('issues once per rotation, redacts reads and leaves the public key intact', async () => {
		const owner = await createOwnerWithApiKey({ scopes: ['workflow:read'] });
		const service = Container.get(McpServerApiKeyService);
		const repository = Container.get(ApiKeyRepository);
		const where = { userId: owner.id, audience: 'mcp-server-api' } as const;
		await expect(service.getApiKey(owner)).rejects.toThrow(NotFoundError);
		expect(await repository.countBy(where)).toBe(0);

		const first = await service.rotateApiKey(owner);
		expect((await repository.findOneByOrFail(where)).scopes).toEqual(getApiKeyScopesForRole(owner));
		expect((await service.getApiKey(owner)).apiKey).toBe('******' + first.apiKey.slice(-4));
		const second = await service.rotateApiKey(owner);
		expect(await service.authenticate(first.apiKey)).toBeUndefined();
		const result = await service.authenticate(second.apiKey);
		expect(result?.user.id).toBe(owner.id);
		expect(result?.scopes).toContain('workflow:read');
		expect(await repository.countBy(where)).toBe(1);
		expect(await repository.countBy({ apiKey: owner.apiKeys[0].apiKey })).toBe(1);
	});
});
