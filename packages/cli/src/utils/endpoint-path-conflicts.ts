import type { GlobalConfig } from '@n8n/config';

interface EndpointRoute {
	envVar: string;
	value: string;
	/** The path that Express mounts the routes on. */
	mountPath: string;
	/**
	 * How many path segments below `mountPath` the route answers, also with a 404.
	 * A longer path within this depth is unreachable. 0 means the route has only
	 * fixed routes and leaves other paths to later handlers.
	 */
	depth: number;
}

const segmentsBelow = (parent: string, child: string): number =>
	child.split('/').length - parent.split('/').length;

/** Express matches routes case-insensitively, so `API` also overlaps `api`. */
const isSegmentPrefixOrEqual = (a: string, b: string): boolean => {
	const lowerA = a.toLowerCase();
	const lowerB = b.toLowerCase();
	return lowerA === lowerB || lowerB.startsWith(`${lowerA}/`);
};

/** `outer` takes the requests of `inner`, whose path is equal to or under the path of `outer`. */
const takesRequestsOf = (outer: EndpointRoute, inner: EndpointRoute): boolean => {
	if (!isSegmentPrefixOrEqual(outer.mountPath, inner.mountPath)) return false;
	if (outer.mountPath.toLowerCase() === inner.mountPath.toLowerCase()) return true;

	// Webhook-style routes register before the REST controllers, so a path under
	// REST, like `rest/workflows`, hides REST routes. The public API path ends
	// in `v1`, and no REST controller uses that prefix.
	if (outer.envVar === 'N8N_ENDPOINT_REST') return inner.envVar !== 'N8N_PUBLIC_API_ENDPOINT';

	return segmentsBelow(outer.mountPath, inner.mountPath) < outer.depth;
};

const overlaps = (a: EndpointRoute, b: EndpointRoute): boolean =>
	takesRequestsOf(a, b) || takesRequestsOf(b, a);

const catchAll = (envVar: string, value: string): EndpointRoute => ({
	envVar,
	value,
	mountPath: value,
	depth: Infinity,
});

// Waiting routes are `/:path{/:suffix}`, so they answer at most two segments.
const waiting = (envVar: string, value: string): EndpointRoute => ({
	...catchAll(envVar, value),
	depth: 2,
});

/** The routes that `AbstractServer` registers before the body parser and the controllers. */
const webhookRoutes = ({ endpoints }: GlobalConfig): EndpointRoute[] => [
	catchAll('N8N_ENDPOINT_FORM', endpoints.form),
	catchAll('N8N_ENDPOINT_WEBHOOK', endpoints.webhook),
	waiting('N8N_ENDPOINT_FORM_WAIT', endpoints.formWaiting),
	waiting('N8N_ENDPOINT_WEBHOOK_WAIT', endpoints.webhookWaiting),
	catchAll('N8N_ENDPOINT_MCP', endpoints.mcp),
	catchAll('N8N_ENDPOINT_FORM_TEST', endpoints.formTest),
	catchAll('N8N_ENDPOINT_WEBHOOK_TEST', endpoints.webhookTest),
	catchAll('N8N_ENDPOINT_MCP_TEST', endpoints.mcpTest),
];

/**
 * Finds endpoint paths where one route takes the requests of another. Two
 * routes overlap when their paths are equal, when a route answers requests
 * at the depth of a path under it, or when a webhook-style path is under the
 * REST path. For example, the webhook path `prefix` overlaps `prefix/test`, but
 * `webhook` does not overlap `webhook-test`.
 *
 * @returns One line for each overlapping pair. Empty when nothing overlaps.
 */
export function findEndpointPathConflicts(globalConfig: GlobalConfig): string[] {
	const { endpoints, publicApi } = globalConfig;
	const routes: EndpointRoute[] = [
		// REST controllers register fixed routes and have no fallback under the REST path.
		{
			envVar: 'N8N_ENDPOINT_REST',
			value: endpoints.rest,
			mountPath: endpoints.rest,
			depth: 0,
		},
		// The public API mounts only under its version, and answers 404 for unknown paths there.
		{
			envVar: 'N8N_PUBLIC_API_ENDPOINT',
			value: publicApi.path,
			mountPath: `${publicApi.path}/v1`,
			depth: Infinity,
		},
		catchAll('N8N_ENDPOINT_AGENT_WEBHOOK', endpoints.agentWebhook),
		...webhookRoutes(globalConfig),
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

/** The path before the first parameter or wildcard, for example `mcp-servers` for `/mcp-servers/:slug`. */
const fixedPart = (path: string): string => {
	const segments = path.split('/').filter(Boolean);
	const firstDynamic = segments.findIndex((segment) => /[:*{(]/.test(segment));
	return (firstDynamic === -1 ? segments : segments.slice(0, firstDynamic)).join('/');
};

/**
 * Finds webhook-style paths that hide a route of a root-level controller. The
 * webhook routes register before the controllers, so a request to the
 * controller route reaches the webhook handler. For example,
 * `N8N_ENDPOINT_MCP=mcp-server` hides `/mcp-server/http`.
 *
 * @param rootPaths The paths that the root-level controllers registered.
 * @returns One line for each hidden path. Empty when nothing overlaps.
 */
export function findRootPathConflicts(globalConfig: GlobalConfig, rootPaths: string[]): string[] {
	const { agentWebhook } = globalConfig.endpoints;
	const conflicts = new Set<string>();

	for (const rootPath of rootPaths) {
		const mountPath = fixedPart(rootPath);
		// `findEndpointPathConflicts` already checks the paths under the agent webhook path.
		if (isSegmentPrefixOrEqual(agentWebhook, mountPath)) continue;

		const controllerRoute: EndpointRoute = {
			envVar: rootPath,
			value: rootPath,
			mountPath,
			depth: 0,
		};
		for (const route of webhookRoutes(globalConfig)) {
			if (takesRequestsOf(route, controllerRoute)) {
				conflicts.add(`${route.envVar}="${route.value}" overlaps the n8n path "/${mountPath}"`);
			}
		}
	}

	return [...conflicts];
}
