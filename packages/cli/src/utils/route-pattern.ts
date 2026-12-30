import { isRecord } from '@n8n/utils/is-record';
import type { Request } from 'express';

/**
 * The route pattern a request matched, with parameter names rather than values, for example
 * `/rest/workflows/:workflowId`. Express sets `req.route` before a route's own middleware chain
 * runs, so a gate registered on the route sees its pattern. `req.baseUrl` is the mount path as
 * matched, so a parameter in a controller prefix, such as `/rest/projects/:projectId/agents`,
 * arrives with its value filled in; the routers merge their parameters, so each matched segment
 * goes back to its name.
 */
export function getRoutePattern(req: Request): string {
	const route: unknown = req.route;
	const routePath = isRecord(route) && typeof route.path === 'string' ? route.path : '';
	const params = isRecord(req.params) ? Object.entries(req.params) : [];
	const mount = req.baseUrl
		.split('/')
		.map((segment) => {
			const param = params.find(([, value]) => value === segment);
			return param ? `:${param[0]}` : segment;
		})
		.join('/');
	return `${mount}${routePath}`;
}
