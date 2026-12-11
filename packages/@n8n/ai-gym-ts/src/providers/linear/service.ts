import { bearerToken } from '../../core/http';
import { notImplemented, type ServiceDefinition, unknownTenant } from '../../core/service';
import { handleGraphql } from './graphql';
import { handleMcp, unauthorized } from './mcp';
import { KIND, linearSeedRecords, VIEWER } from './world';

/**
 * Linear: the Linear MCP server (`mcp.ts`) and the GraphQL API that the Linear node calls
 * (`graphql.ts`). Both read and write the same world of a tenant.
 */
export const linear: ServiceDefinition = {
	slug: 'linear',
	hosts: ['mcp.linear.app', 'api.linear.app'],
	tokenPrefix: 'lin_api_',

	seedRecords: linearSeedRecords,

	mintCredential(_context, token, secret) {
		return {
			service: 'linear',
			type: 'linearApi',
			account: VIEWER.email,
			apiKey: token,
			signingSecret: secret,
			token,
		};
	},

	handle(context, request) {
		if (request.host === 'api.linear.app' && request.path === '/graphql') {
			if (request.method !== 'POST') return notImplemented('Linear', 'does not serve this method');
			const token = bearerToken(request);
			if (!token || !context.ownsToken('linear', token)) return unauthorized();
			return handleGraphql(context, request);
		}
		if (request.host === 'mcp.linear.app') return handleMcp(context, request);
		return notImplemented('Linear', 'does not serve this path');
	},

	replyWithoutTenant() {
		return unknownTenant();
	},

	stateView(context) {
		return {
			organization: context.store.get(KIND.meta, 'org'),
			teams: context.store.list(KIND.team),
			states: context.store.list(KIND.state),
			labels: context.store.list(KIND.label),
			users: context.store.list(KIND.user),
			issues: context.store.list(KIND.issue),
			comments: context.store.list(KIND.comment),
			attachments: context.store.list(KIND.attachment),
		};
	},
};
