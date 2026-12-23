import { AGENTS_LIST_VIEW, PROJECT_AGENTS } from '@n8n/frontend-constants/agents';
import { VIEWS } from '@n8n/frontend-constants/views';
import { defineFrontendModule } from '@n8n/frontend-module-sdk';
import { i18n } from '@n8n/i18n';
import { useRBACStore } from '@n8n/stores/rbac.store';
import type { NavigationGuard } from 'vue-router';

import {
	MCP_SERVER_CONNECTIONS_VIEW,
	MCP_SERVER_LOGS_VIEW,
	MCP_SERVER_SHARE_PATH,
	MCP_SERVER_SHARE_VIEW,
	MCP_SERVER_VIEW,
	MCP_SERVERS_LIST_VIEW,
	MCP_SERVERS_SETTINGS_VIEW,
	PROJECT_MCP_SERVERS,
} from './mcp-servers.constants';
import {
	getMcpServerPermissions,
	isCustomMcpServersEnabled,
	isCustomMcpServersFlagEnabled,
} from './mcp-servers.permissions';

const McpServersListView = async () => await import('./views/McpServersListView.vue');
const McpServerView = async () => await import('./views/McpServerView.vue');
const McpServerShareView = async () => await import('./views/McpServerShareView.vue');
const SettingsMcpServersView = async () => await import('./views/SettingsMcpServersView.vue');

// The guards read the PostHog flag. Each guarded route sets `waitForFeatureFlags`, so the shell
// waits for flags that are still loading before the guards run. A guard must not wait itself:
// Vue Router does not cancel the redirect of a guard when a newer navigation starts during the
// wait, so a late redirect can replace the page that the person opened since.
const guardSettingsRoute: NavigationGuard = () =>
	isCustomMcpServersFlagEnabled() || { name: VIEWS.SETTINGS };

const guardOverviewRoute: NavigationGuard = () =>
	isCustomMcpServersEnabled() || { name: VIEWS.WORKFLOWS };

function guardProjectRoute(permission: 'canList' | 'canRead'): NavigationGuard {
	return (to) =>
		(isCustomMcpServersEnabled() &&
			typeof to.params.projectId === 'string' &&
			getMcpServerPermissions(to.params.projectId)[permission]) || {
			name: VIEWS.PROJECTS_WORKFLOWS,
			params: { projectId: to.params.projectId },
		};
}

export const McpServersModule = defineFrontendModule({
	// Must match the backend module id: both gate off `/rest/module-settings`.
	id: 'mcp-servers',
	name: 'MCP servers',
	description: 'Custom MCP servers that hand workflows of a project to AI clients',
	icon: 'mcp',
	routes: [
		{
			name: MCP_SERVERS_SETTINGS_VIEW,
			path: 'mcp-servers',
			component: SettingsMcpServersView,
			meta: {
				layout: 'settings',
				middleware: ['authenticated', 'rbac', 'custom'],
				middlewareOptions: { rbac: { scope: 'mcpServer:manage' } },
				telemetry: { pageCategory: 'settings' },
				waitForFeatureFlags: true,
			},
			beforeEnter: guardSettingsRoute,
		},
		{
			name: MCP_SERVERS_LIST_VIEW,
			path: '/home/mcp-servers',
			component: McpServersListView,
			meta: { middleware: ['authenticated', 'custom'], waitForFeatureFlags: true },
			beforeEnter: guardOverviewRoute,
		},
		{
			name: PROJECT_MCP_SERVERS,
			path: 'mcp-servers',
			component: McpServersListView,
			meta: {
				projectRoute: true,
				middleware: ['authenticated', 'custom'],
				waitForFeatureFlags: true,
			},
			beforeEnter: guardProjectRoute('canList'),
		},
		{
			name: MCP_SERVER_VIEW,
			path: 'mcp-servers/:serverId',
			component: McpServerView,
			meta: {
				projectRoute: true,
				middleware: ['authenticated', 'custom'],
				waitForFeatureFlags: true,
			},
			beforeEnter: guardProjectRoute('canRead'),
		},
		{
			name: MCP_SERVER_CONNECTIONS_VIEW,
			path: 'mcp-servers/:serverId/access',
			component: McpServerView,
			meta: {
				projectRoute: true,
				middleware: ['authenticated', 'custom'],
				waitForFeatureFlags: true,
			},
			beforeEnter: guardProjectRoute('canRead'),
		},
		{
			name: MCP_SERVER_LOGS_VIEW,
			path: 'mcp-servers/:serverId/logs',
			component: McpServerView,
			meta: {
				projectRoute: true,
				middleware: ['authenticated', 'custom'],
				waitForFeatureFlags: true,
			},
			beforeEnter: guardProjectRoute('canRead'),
		},
		{
			// Old links from before the tab rename go to `/access`.
			path: 'mcp-servers/:serverId/connections',
			meta: { projectRoute: true },
			redirect: (to) => ({
				name: MCP_SERVER_CONNECTIONS_VIEW,
				params: to.params,
				query: to.query,
				hash: to.hash,
			}),
		},
		{
			// No middleware: anyone with the link opens the page. The backend answers 404 when the
			// flag is off, so the page shows "not found" without a flag check here.
			name: MCP_SERVER_SHARE_VIEW,
			path: `${MCP_SERVER_SHARE_PATH}/:slug`,
			component: McpServerShareView,
			meta: { layout: 'auth' },
		},
	],
	settingsPages: [
		{
			id: 'settings-mcp-servers',
			order: 15,
			section: 'ai',
			icon: 'mcp',
			get label() {
				return i18n.baseText('settings.mcpServers');
			},
			position: 'top',
			route: { to: { name: MCP_SERVERS_SETTINGS_VIEW } },
			preview: true,
			get available() {
				return isCustomMcpServersFlagEnabled() && useRBACStore().hasScope('mcpServer:manage');
			},
		},
	],
	projectTabs: {
		overview: [
			{
				// A getter: the shell reads the label at render time, after it loads the locale.
				get label() {
					return i18n.baseText('mcpServers.tab');
				},
				value: MCP_SERVERS_LIST_VIEW,
				hasPreviewBadge: true,
				// The shell adds module tabs after its own tabs. Without "Agents", the tab goes last.
				insertAfter: AGENTS_LIST_VIEW,
				to: { name: MCP_SERVERS_LIST_VIEW },
				available: () => isCustomMcpServersEnabled(),
			},
		],
		project: [
			{
				get label() {
					return i18n.baseText('mcpServers.tab');
				},
				value: PROJECT_MCP_SERVERS,
				hasPreviewBadge: true,
				insertAfter: PROJECT_AGENTS,
				dynamicRoute: { name: PROJECT_MCP_SERVERS, includeProjectId: true },
				available: (projectId) =>
					isCustomMcpServersEnabled() &&
					projectId !== undefined &&
					getMcpServerPermissions(projectId).canList,
			},
		],
	},
});
