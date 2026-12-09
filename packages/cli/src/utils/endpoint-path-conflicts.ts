import type { GlobalConfig } from '@n8n/config';

interface EndpointRoute {
	envVar: string;
	value: string;
	/** The path that Express mounts the routes on. */
	mountPath: string;
	/** Answers every request under `mountPath`, also with a 404, so a longer path behind it is unreachable. */
	catchAll: boolean;
}

/** Express matches routes case-insensitively, so `API` also overlaps `api`. */
const isSegmentPrefixOrEqual = (a: string, b: string): boolean => {
	const lowerA = a.toLowerCase();
	const lowerB = b.toLowerCase();
	return lowerA === lowerB || lowerB.startsWith(`${lowerA}/`);
};

const overlaps = (a: EndpointRoute, b: EndpointRoute): boolean =>
	a.mountPath.toLowerCase() === b.mountPath.toLowerCase() ||
	(a.catchAll && isSegmentPrefixOrEqual(a.mountPath, b.mountPath)) ||
	(b.catchAll && isSegmentPrefixOrEqual(b.mountPath, a.mountPath));

/**
 * Finds endpoint paths where one route takes the requests of another. Two
 * routes overlap when their paths are equal, or when a catch-all route is a
 * path-segment prefix of the other route. For example, the webhook path
 * `prefix` overlaps `prefix/test`, but `webhook` does not overlap `webhook-test`.
 *
 * @returns One line for each overlapping pair. Empty when nothing overlaps.
 */
export function findEndpointPathConflicts(globalConfig: GlobalConfig): string[] {
	const { endpoints, publicApi } = globalConfig;
	const catchAll = (envVar: string, value: string): EndpointRoute => ({
		envVar,
		value,
		mountPath: value,
		catchAll: true,
	});

	const routes: EndpointRoute[] = [
		// REST controllers register fixed routes and have no fallback under the REST path.
		{
			envVar: 'N8N_ENDPOINT_REST',
			value: endpoints.rest,
			mountPath: endpoints.rest,
			catchAll: false,
		},
		// The public API mounts only under its version, and answers 404 for unknown paths there.
		{
			envVar: 'N8N_PUBLIC_API_ENDPOINT',
			value: publicApi.path,
			mountPath: `${publicApi.path}/v1`,
			catchAll: true,
		},
		catchAll('N8N_ENDPOINT_AGENT_WEBHOOK', endpoints.agentWebhook),
		catchAll('N8N_ENDPOINT_FORM', endpoints.form),
		catchAll('N8N_ENDPOINT_WEBHOOK', endpoints.webhook),
		catchAll('N8N_ENDPOINT_FORM_WAIT', endpoints.formWaiting),
		catchAll('N8N_ENDPOINT_WEBHOOK_WAIT', endpoints.webhookWaiting),
		catchAll('N8N_ENDPOINT_MCP', endpoints.mcp),
		catchAll('N8N_ENDPOINT_FORM_TEST', endpoints.formTest),
		catchAll('N8N_ENDPOINT_WEBHOOK_TEST', endpoints.webhookTest),
		catchAll('N8N_ENDPOINT_MCP_TEST', endpoints.mcpTest),
	];

	const conflicts: string[] = [];
	for (let i = 0; i < routes.length; i++) {
		for (let j = i + 1; j < routes.length; j++) {
			const a = routes[i];
			const b = routes[j];
			if (overlaps(a, b)) {
				conflicts.push(`${a.envVar}="${a.value}" overlaps ${b.envVar}="${b.value}"`);
			}
		}
	}

	return conflicts;
}
