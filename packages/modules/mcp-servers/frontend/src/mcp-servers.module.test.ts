import { AGENTS_LIST_VIEW, PROJECT_AGENTS } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import type { Scope } from '@n8n/permissions';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createMemoryHistory, createRouter, type RouteRecordRaw } from 'vue-router';

import {
	MCP_SERVER_CONNECTIONS_VIEW,
	MCP_SERVER_LOGS_VIEW,
	MCP_SERVER_SHARE_VIEW,
	MCP_SERVER_VIEW,
	MCP_SERVERS_LIST_VIEW,
	MCP_SERVERS_SETTINGS_VIEW,
	PROJECT_MCP_SERVERS,
} from './mcp-servers.constants';
import { McpServersModule } from './mcp-servers.module';

const waitForFlags = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@n8n/stores/posthog.store', async (importOriginal) => ({
	...(await importOriginal<typeof import('@n8n/stores/posthog.store')>()),
	waitForFeatureFlagsWithTimeout: waitForFlags,
}));

/** The value of the PostHog flag. A test can change it while a guard waits. */
const flags = { customMcpServers: false };

const stub = { render: () => null };

const route = (name: string) => {
	const found = McpServersModule.routes?.find(
		(candidate) => 'name' in candidate && candidate.name === name,
	);
	if (!found) throw new Error(`No route ${name}`);
	return { ...found, component: stub } as RouteRecordRaw;
};

const overviewTab = McpServersModule.projectTabs?.overview?.[0];
const projectTab = McpServersModule.projectTabs?.project?.[0];
const settingsPage = () =>
	McpServersModule.settingsPages?.find((item) => item.id === 'settings-mcp-servers');

const redirectRoutes: RouteRecordRaw[] =
	McpServersModule.routes?.filter((candidate) => 'redirect' in candidate) ?? [];

function createTestRouter() {
	return createRouter({
		history: createMemoryHistory(),
		routes: [
			route(MCP_SERVERS_LIST_VIEW),
			{
				path: '/settings',
				name: VIEWS.SETTINGS,
				component: stub,
				children: [route(MCP_SERVERS_SETTINGS_VIEW)],
			},
			{ path: '/home/workflows', name: VIEWS.WORKFLOWS, component: stub },
			{
				path: '/projects/:projectId',
				children: [
					route(PROJECT_MCP_SERVERS),
					route(MCP_SERVER_VIEW),
					route(MCP_SERVER_CONNECTIONS_VIEW),
					route(MCP_SERVER_LOGS_VIEW),
					...redirectRoutes,
					{ path: 'workflows', name: VIEWS.PROJECTS_WORKFLOWS, component: stub },
				],
			},
		],
	});
}

function setUp({
	flag = true,
	enabled = true,
	scopes = [] as Scope[],
	globalScopes = [] as Scope[],
} = {}) {
	useSettingsStore().moduleSettings = { 'mcp-servers': { enabled } };
	useRBACStore().setGlobalScopes(globalScopes);
	flags.customMcpServers = flag;
	capabilityRegistry.provide(capabilities.customMcpServersEnabled, () => flags.customMcpServers);
	capabilityRegistry.provide(capabilities.projectPermissions, {
		scopesFor: () => scopes,
		isReadOnly: () => false,
	});
}

describe('McpServersModule', () => {
	afterEach(() => {
		capabilityRegistry.clear();
		vi.clearAllMocks();
	});

	it('has the id of the backend module', () => {
		expect(McpServersModule.id).toBe('mcp-servers');
	});

	describe('settings page', () => {
		it('registers a preview settings link in the AI section for admins when the flag is on', () => {
			setUp({ flag: true, enabled: true, globalScopes: ['mcpServer:manage'] });

			expect(settingsPage()).toMatchObject({
				id: 'settings-mcp-servers',
				order: 15,
				section: 'ai',
				icon: 'mcp',
				label: 'MCP servers',
				preview: true,
				route: { to: { name: MCP_SERVERS_SETTINGS_VIEW } },
				available: true,
			});
		});

		it('keeps the settings link visible when the admin switch is off so admins can turn it back on', () => {
			setUp({ flag: true, enabled: false, globalScopes: ['mcpServer:manage'] });

			expect(settingsPage()?.available).toBe(true);
		});

		it('hides the settings link when the flag is off or the user lacks mcpServer:manage', () => {
			setUp({ flag: false, globalScopes: ['mcpServer:manage'] });
			expect(settingsPage()?.available).toBe(false);

			capabilityRegistry.clear();
			setUp({ flag: true, globalScopes: [] });
			expect(settingsPage()?.available).toBe(false);
		});
	});

	describe('tabs', () => {
		it('puts the "MCP" tab after "Agents" with a Preview badge', () => {
			expect(overviewTab).toMatchObject({
				label: 'MCP',
				hasPreviewBadge: true,
				insertAfter: AGENTS_LIST_VIEW,
				to: { name: MCP_SERVERS_LIST_VIEW },
			});
			expect(projectTab).toMatchObject({
				label: 'MCP',
				hasPreviewBadge: true,
				insertAfter: PROJECT_AGENTS,
				dynamicRoute: { name: PROJECT_MCP_SERVERS, includeProjectId: true },
			});
		});

		it('shows the tabs only when both the flag and the admin switch are on', () => {
			setUp({ flag: true, enabled: true, scopes: ['mcpServer:list'] });
			expect(overviewTab?.available?.()).toBe(true);
			expect(projectTab?.available?.('project-1')).toBe(true);

			capabilityRegistry.clear();
			setUp({ flag: true, enabled: false, scopes: ['mcpServer:list'] });
			expect(overviewTab?.available?.()).toBe(false);
			expect(projectTab?.available?.('project-1')).toBe(false);

			capabilityRegistry.clear();
			setUp({ flag: false, enabled: true, scopes: ['mcpServer:list'] });
			expect(overviewTab?.available?.()).toBe(false);
			expect(projectTab?.available?.('project-1')).toBe(false);
		});

		it('hides the tabs when the shell provides no flag', () => {
			expect(overviewTab?.available?.()).toBe(false);
		});

		it('hides the project tab from a person who cannot list servers', () => {
			setUp({ scopes: ['workflow:list'] });

			expect(projectTab?.available?.('project-1')).toBe(false);
		});
	});

	describe('routes', () => {
		it('opens the settings route when the flag is on, even while the admin switch is off', async () => {
			setUp({ flag: true, enabled: false });
			const router = createTestRouter();

			await router.push('/settings/mcp-servers');

			expect(router.currentRoute.value.name).toBe(MCP_SERVERS_SETTINGS_VIEW);
			expect(route(MCP_SERVERS_SETTINGS_VIEW).meta).toMatchObject({
				layout: 'settings',
				middleware: ['authenticated', 'rbac', 'custom'],
				middlewareOptions: { rbac: { scope: 'mcpServer:manage' } },
				telemetry: { pageCategory: 'settings' },
			});
		});

		it('redirects the settings route when the flag is off', async () => {
			setUp({ flag: false });
			const router = createTestRouter();

			await router.push('/settings/mcp-servers');

			expect(router.currentRoute.value.name).toBe(VIEWS.SETTINGS);
		});

		it('opens the share page with no sign-in, in the layout without the sidebar', () => {
			const share = route(MCP_SERVER_SHARE_VIEW);

			expect(share.path).toBe('/mcp-share/:slug');
			expect(share.meta?.middleware).toBeUndefined();
			expect(share.meta?.layout).toBe('auth');
		});

		it('opens the overview list for the variant test of the flag', async () => {
			setUp();
			const router = createTestRouter();

			await router.push('/home/mcp-servers');

			expect(router.currentRoute.value.name).toBe(MCP_SERVERS_LIST_VIEW);
		});

		it.each([
			['the flag is off', { flag: false, enabled: true }],
			['the admin switch is off', { flag: true, enabled: false }],
		])('redirects the overview list to the workflows when %s', async (_case, options) => {
			setUp(options);
			const router = createTestRouter();

			await router.push('/home/mcp-servers');

			expect(router.currentRoute.value.name).toBe(VIEWS.WORKFLOWS);
		});

		it('opens the project list for a person who can list servers', async () => {
			setUp({ scopes: ['mcpServer:list'] });
			const router = createTestRouter();

			await router.push('/projects/project-1/mcp-servers');

			expect(router.currentRoute.value.name).toBe(PROJECT_MCP_SERVERS);
		});

		it.each([
			['the flag is off', { flag: false, scopes: ['mcpServer:list'] as Scope[] }],
			['the admin switch is off', { enabled: false, scopes: ['mcpServer:list'] as Scope[] }],
			['the person cannot list servers', { scopes: ['workflow:list'] as Scope[] }],
		])('redirects the project list to the workflows when %s', async (_case, options) => {
			setUp(options);
			const router = createTestRouter();

			await router.push('/projects/project-1/mcp-servers');

			expect(router.currentRoute.value.name).toBe(VIEWS.PROJECTS_WORKFLOWS);
			expect(router.currentRoute.value.params).toEqual({ projectId: 'project-1' });
		});

		it.each([
			['/projects/project-1/mcp-servers/server-1', MCP_SERVER_VIEW],
			['/projects/project-1/mcp-servers/server-1/access', MCP_SERVER_CONNECTIONS_VIEW],
			['/projects/project-1/mcp-servers/server-1/logs', MCP_SERVER_LOGS_VIEW],
		])('opens %s for a person who can read servers', async (path, name) => {
			setUp({ scopes: ['mcpServer:read'] });
			const router = createTestRouter();

			await router.push(path);

			expect(router.currentRoute.value.name).toBe(name);
		});

		it('redirects old /connections links to /access and keeps query and hash', async () => {
			setUp({ scopes: ['mcpServer:read'] });
			const router = createTestRouter();

			await router.push('/projects/project-1/mcp-servers/server-1/connections?tab=1#top');

			expect(router.currentRoute.value.name).toBe(MCP_SERVER_CONNECTIONS_VIEW);
			expect(router.currentRoute.value.fullPath).toBe(
				'/projects/project-1/mcp-servers/server-1/access?tab=1#top',
			);
		});

		it('redirects old /connections links to workflows when the person cannot read servers', async () => {
			setUp({ scopes: ['mcpServer:list'] });
			const router = createTestRouter();

			await router.push('/projects/project-1/mcp-servers/server-1/connections');

			expect(router.currentRoute.value.name).toBe(VIEWS.PROJECTS_WORKFLOWS);
		});

		it('redirects the server page to the workflows when the person cannot read servers', async () => {
			setUp({ scopes: ['mcpServer:list'] });
			const router = createTestRouter();

			await router.push('/projects/project-1/mcp-servers/server-1');

			expect(router.currentRoute.value.name).toBe(VIEWS.PROJECTS_WORKFLOWS);
		});
	});

	describe('flags that arrive after the page opens', () => {
		it.each([
			['/settings/mcp-servers', MCP_SERVERS_SETTINGS_VIEW],
			['/home/mcp-servers', MCP_SERVERS_LIST_VIEW],
			['/projects/project-1/mcp-servers', PROJECT_MCP_SERVERS],
			['/projects/project-1/mcp-servers/server-1', MCP_SERVER_VIEW],
			['/projects/project-1/mcp-servers/server-1/access', MCP_SERVER_CONNECTIONS_VIEW],
			['/projects/project-1/mcp-servers/server-1/logs', MCP_SERVER_LOGS_VIEW],
		])('opens %s when the flag arrives while the guard waits', async (path, name) => {
			setUp({ flag: false, scopes: ['mcpServer:list', 'mcpServer:read'] });
			waitForFlags.mockImplementationOnce(async () => {
				flags.customMcpServers = true;
			});
			const router = createTestRouter();

			await router.push(path);

			expect(waitForFlags).toHaveBeenCalledWith(expect.anything(), 3000);
			expect(router.currentRoute.value.name).toBe(name);
		});

		it('redirects when the flag is still off after the wait', async () => {
			setUp({ flag: false });
			const router = createTestRouter();

			await router.push('/home/mcp-servers');

			expect(waitForFlags).toHaveBeenCalledTimes(1);
			expect(router.currentRoute.value.name).toBe(VIEWS.WORKFLOWS);
		});

		it('does not wait when the flag is already on', async () => {
			setUp({ scopes: ['mcpServer:read'] });
			const router = createTestRouter();

			await router.push('/projects/project-1/mcp-servers/server-1');

			expect(waitForFlags).not.toHaveBeenCalled();
			expect(router.currentRoute.value.name).toBe(MCP_SERVER_VIEW);
		});
	});
});
