import { JwtService } from '@n8n/backend-services';
import { testDb } from '@n8n/backend-test-utils';
import { ApiKeyRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import { NotFoundError } from '@n8n/errors';
import { getApiKeyScopesForRole } from '@n8n/permissions';

import { createMember, createOwnerWithApiKey } from '@test-integration/db/users';

import { McpServerApiKeyService } from '../mcp-api-key.service';
import { McpProtectedResource } from '../mcp-protected-resource';
import { McpSettingsService } from '../mcp.settings.service';

describe('Instance MCP key rotation', () => {
	beforeAll(async () => {
		await testDb.init();
		await Container.get(McpSettingsService).setEnabled(true);
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('limits the signed editor grant to enabled scopes at rotation and at use', async () => {
		const member = await createMember();
		const service = Container.get(McpServerApiKeyService);
		let enabled = true;
		Container.get(McpProtectedResource).registerOperations([
			{ name: 'list_apps', scope: { editor: 'app:list' }, enabled: () => enabled },
			{ name: 'read_app', scope: { editor: 'app:read' }, enabled: () => !enabled },
			{ name: 'usage', scope: { editor: 'modelUsage:read' } },
			{ name: 'changes', scope: { editor: 'breakingChanges:list' } },
		]);

		const { apiKey, scopes } = await service.rotateApiKey(member);
		expect(Container.get(JwtService).verify('mcpApiKey', apiKey)).toMatchObject({
			editorScopes: ['app:list', 'breakingChanges:list'],
		});
		expect(scopes).not.toContain('app:list');
		enabled = false;
		expect((await service.authenticate(apiKey))?.editorScopes).toEqual(['breakingChanges:list']);
	});

	it('stores only eligible preset scopes and checks the current operations on each use', async () => {
		const member = await createMember();
		const service = Container.get(McpServerApiKeyService);
		const resource = Container.get(McpProtectedResource);
		let changed = false;
		resource.registerOperations([
			{ name: 'list', scope: 'workflow:list', risk: 'read' },
			{ name: 'get', scope: 'workflow:read', risk: 'read' },
			{ name: 'create', scope: 'workflow:create', risk: 'write' },
			{ name: 'update', scope: { allOf: ['workflow:read', 'workflow:update'] }, risk: 'write' },
			{ name: 'delete', scope: 'workflow:delete', risk: 'destructive' },
			{ name: 'list_apps', scope: { editor: 'app:list' }, risk: 'read' },
			{ name: 'create_app', scope: { editor: 'app:create' }, risk: 'write' },
			{ name: 'share', scope: { editor: 'workflow:share' }, risk: 'admin' },
			{ name: 'unavailable', scope: 'agent:read', risk: 'read', enabled: () => false },
			{ name: 'unknown', scope: 'agent:list' },
			{ name: 'changed', scope: 'workflow:read', risk: 'write', enabled: () => changed },
		]);

		const readOnly = await service.rotateApiKey(member, 'read-only');
		expect(readOnly.scopes.sort()).toEqual(['workflow:list', 'workflow:read']);
		expect((await service.authenticate(readOnly.apiKey))?.editorScopes).toEqual(['app:list']);
		changed = true;
		expect((await service.authenticate(readOnly.apiKey))?.scopes).toEqual(['workflow:list']);

		const build = await service.rotateApiKey(member, 'build');
		expect(build.scopes.sort()).toEqual([
			'workflow:create',
			'workflow:list',
			'workflow:read',
			'workflow:update',
		]);
		expect((await service.authenticate(build.apiKey))?.editorScopes).toEqual([
			'app:list',
			'app:create',
		]);

		const full = await service.rotateApiKey(member, 'full');
		expect(full.scopes).toContain('workflow:delete');
		expect(full.scopes).not.toContain('agent:read');
		expect((await service.authenticate(full.apiKey))?.editorScopes).toContain('workflow:share');
	});

	it('lets a read-only owner view reports without granting administration', async () => {
		const owner = await createOwnerWithApiKey({ scopes: ['workflow:read'] });
		const service = Container.get(McpServerApiKeyService);
		Container.get(McpProtectedResource).registerOperations([
			{ name: 'list', scope: 'workflow:list', risk: 'read' },
			{ name: 'overview', scope: 'insights:read', risk: 'read' },
			{ name: 'limits', scope: 'executionLimit:read', risk: 'read' },
			{ name: 'usage', scope: { editor: 'modelUsage:read' }, risk: 'read' },
			{ name: 'delete', scope: 'workflow:delete', risk: 'destructive' },
		]);
		const { apiKey } = await service.rotateApiKey(owner, 'read-only');
		const grant = await service.authenticate(apiKey);
		expect(grant?.scopes.slice().sort()).toEqual([
			'executionLimit:read',
			'insights:read',
			'workflow:list',
		]);
		expect(grant?.editorScopes).toEqual(['modelUsage:read']);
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
