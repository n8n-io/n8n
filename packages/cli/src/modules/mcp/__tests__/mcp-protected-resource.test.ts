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
