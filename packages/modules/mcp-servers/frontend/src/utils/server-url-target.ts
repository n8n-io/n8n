import type { McpServerResponse, McpServerUrlTarget } from '@n8n/api-types';

type ServerState = Pick<McpServerResponse, 'publishState'>;

/** The production URL serves only a published version, so it is off until the first publish. */
export function isProductionUrlAvailable(server: ServerState): boolean {
	return server.publishState.status === 'published';
}

/**
 * The URL to show: the pick of the user, else the default of the server.
 * Without a pick, the test URL shows while the draft has changes, so the builder tests the changes first.
 */
export function urlTargetFor(
	server: ServerState,
	picked: McpServerUrlTarget | null = null,
): McpServerUrlTarget {
	if (!isProductionUrlAvailable(server)) return 'preview';
	if (picked) return picked;
	return server.publishState.hasPendingChanges ? 'preview' : 'published';
}
