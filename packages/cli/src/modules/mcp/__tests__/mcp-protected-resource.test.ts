import type { LicenseState, ModuleRegistry } from '@n8n/backend-common';
import type { UrlService } from '@n8n/backend-services';
import { GlobalConfig } from '@n8n/config';
import type { ResourceUser } from '@n8n/inbound-auth';
import { mock } from 'vitest-mock-extended';

import { McpProtectedResource } from '../mcp-protected-resource';
import { McpConfig } from '../mcp.config';
import type { McpSettingsService } from '../mcp.settings.service';

function setup() {
	const url = mock<UrlService>();
	url.getInstanceBaseUrl.mockReturnValue('https://n8n.test/base/');
	const settings = mock<McpSettingsService>();
	settings.isEnabled.mockResolvedValue(true);
	const config = new McpConfig();
	const modules = mock<ModuleRegistry>();
	modules.isActive.mockReturnValue(true);
	const resource = new McpProtectedResource(
		url,
		settings,
		config,
		new GlobalConfig(),
		modules,
		mock<LicenseState>(),
	);
	const member: ResourceUser = {
		id: 'member',
		createdAt: new Date(0),
		role: { slug: 'global:member', scopes: [{ slug: 'mcp:oauth' }] },
	};
	return { resource, settings, config, modules, member };
}

describe('McpProtectedResource', () => {
	it.each(['disabled', 'no role permission', 'inactive inbound authentication', 'enabled'])(
		'checks current access at authorization: %s',
		async (condition) => {
			const { resource, settings, member, modules } = setup();
			resource.registerOperations([{ name: 'read', scope: 'workflow:read' }]);
			settings.isEnabled.mockResolvedValue(condition !== 'disabled');
			if (condition === 'no role permission') member.role.scopes = [];
			if (condition === 'inactive inbound authentication') {
				modules.isActive.mockImplementation((name) => name !== 'inbound-auth-core');
			}

			expect(await resource.authorize(member)).toBe(condition === 'enabled');
		},
	);

	it('offers enabled project operations but checks the current role for global grants', async () => {
		const { resource, member } = setup();
		resource.registerOperations([
			{ name: 'list_apps', scope: { editor: 'app:list' } },
			{ name: 'read_document', scope: { editor: 'knowledge:read' } },
			{ name: 'delete_document', scope: { editor: 'knowledge:delete' }, enabled: () => false },
			{ name: 'read_usage', scope: { editor: 'modelUsage:read' } },
			{ name: 'list_workers', scope: { editor: 'workersView:manage' } },
		]);
		member.role.scopes.push({ slug: 'workersView:manage' });

		expect(resource.getScopeTools()).toEqual({
			'instance:app:list': ['list_apps'],
			'instance:knowledge:read': ['read_document'],
			'instance:modelUsage:read': ['read_usage'],
			'instance:workersView:manage': ['list_workers'],
		});
		expect(await resource.getGrantableScopes(member)).toEqual([
			'instance:app:list',
			'instance:knowledge:read',
			'instance:workersView:manage',
		]);
		member.role.slug = 'global:chatUser';
		expect(await resource.getGrantableScopes(member)).toEqual([]);
	});

	it('reports the scope requirements and risk of enabled key operations only', () => {
		const { resource } = setup();
		resource.registerOperations([
			{ name: 'read', scope: 'workflow:read', risk: 'read' },
			{ name: 'edit', scope: { allOf: ['workflow:read', 'workflow:update'] }, risk: 'write' },
			{ name: 'remove', scope: 'workflow:delete', risk: 'destructive', enabled: () => false },
		]);
		expect(resource.getKeyOperations()).toEqual([
			{ scope: 'workflow:read', risk: 'read' },
			{ scope: { allOf: ['workflow:read', 'workflow:update'] }, risk: 'write' },
		]);
	});

	it('restricts consent to enabled operations and the current role', async () => {
		const { resource, member } = setup();
		resource.registerOperations([
			{ name: 'list_workflows', scope: { anyOf: ['workflow:list', 'workflow:read'] } },
			{ name: 'delete_workflow', scope: 'workflow:delete', enabled: () => false },
			{ name: 'delete_user', scope: 'user:delete' },
		]);

		expect(await resource.getGrantableScopes(member)).toEqual([
			'instance:workflow:list',
			'instance:workflow:read',
		]);
	});
});
