import { VIEWS } from '@n8n/frontend-constants/views';
import { capabilities, capabilityRegistry } from '@n8n/frontend-module-sdk';
import { getResourcePermissions } from '@n8n/permissions';
import { usePostHog, waitForFeatureFlagsWithTimeout } from '@n8n/stores/posthog.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import type { RouteLocationNormalized, RouteLocationRaw } from 'vue-router';

const FLAG_WAIT_TIMEOUT_MS = 3000;

/** Whether the PostHog flag turns custom MCP servers on. No provider means off. */
export function isCustomMcpServersFlagEnabled() {
	return capabilityRegistry.tryUse(capabilities.customMcpServersEnabled)?.() === true;
}

/**
 * For a route guard: waits for flags that are still loading before the guard reads the flag.
 * The editor gets the flags with the login response. When that fails, the PostHog SDK sends them
 * later, and until then the flag reads as off. No wait when the flag is on or no flags are
 * pending. The wait stops after 3 seconds, so a deep link never hangs.
 */
export async function waitForCustomMcpServersFlag() {
	if (isCustomMcpServersFlagEnabled()) return;
	await waitForFeatureFlagsWithTimeout(usePostHog(), FLAG_WAIT_TIMEOUT_MS);
}

/** Whether custom MCP servers are available: both the PostHog flag and the admin switch are on. */
export function isCustomMcpServersEnabled() {
	return (
		isCustomMcpServersFlagEnabled() &&
		useSettingsStore().moduleSettings['mcp-servers']?.enabled !== false
	);
}

/**
 * The check of a project route: `true`, or the Workflows page of the project. Both the
 * `beforeEnter` of the route and the page itself run it, because Vue Router does not run
 * `beforeEnter` again when only the params change, for example the project.
 */
export function canOpenProjectRoute(
	to: RouteLocationNormalized,
	permission: 'canList' | 'canRead',
): true | RouteLocationRaw {
	const { projectId } = to.params;
	return (
		(isCustomMcpServersEnabled() &&
			typeof projectId === 'string' &&
			getMcpServerPermissions(projectId)[permission]) || {
			name: VIEWS.PROJECTS_WORKFLOWS,
			params: { projectId },
		}
	);
}

/** Reads reactive state, so call it in a `computed`. */
export function getMcpServerPermissions(projectId: string) {
	const permissions = capabilityRegistry.use(capabilities.projectPermissions);
	const resources = getResourcePermissions(permissions.scopesFor(projectId));
	const mcpServer = resources.mcpServer;
	const writable = !permissions.isReadOnly();

	return {
		canList: Boolean(mcpServer?.list),
		canRead: Boolean(mcpServer?.read),
		canPreviewAsMember:
			writable && Boolean(mcpServer?.connect) && Boolean(resources.workflow?.execute),
		canCreate: writable && Boolean(mcpServer?.create),
		canUpdate: writable && Boolean(mcpServer?.update),
		canDelete: writable && Boolean(mcpServer?.delete),
		canPublish: writable && Boolean(mcpServer?.publish),
		canCreateWorkflow: writable && Boolean(resources.workflow?.create),
		canCreateAgent: writable && Boolean(resources.agent?.create),
		canAddWorkflows:
			writable &&
			Boolean(mcpServer?.update) &&
			Boolean(resources.workflow?.list) &&
			Boolean(resources.workflow?.read) &&
			Boolean(resources.workflow?.execute),
		canAddAgents:
			writable &&
			Boolean(mcpServer?.update) &&
			Boolean(resources.agent?.list) &&
			Boolean(resources.agent?.execute),
	};
}
