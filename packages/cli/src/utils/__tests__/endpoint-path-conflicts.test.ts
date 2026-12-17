import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { findEndpointPathConflicts, findRootPathConflicts } from '../endpoint-path-conflicts';

describe('findEndpointPathConflicts', () => {
	const defaultConfig = () => {
		Container.reset();
		return Container.get(GlobalConfig);
	};

	it('finds no conflicts in the default configuration', () => {
		expect(findEndpointPathConflicts(defaultConfig())).toEqual([]);
	});

	it('finds a test endpoint that the production endpoint path-segment-prefixes', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'Aegie7beasha1aighoh4Ihi4ekoh1yee';
		config.endpoints.webhookTest = 'Aegie7beasha1aighoh4Ihi4ekoh1yee/test';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_ENDPOINT_WEBHOOK="Aegie7beasha1aighoh4Ihi4ekoh1yee" overlaps N8N_ENDPOINT_WEBHOOK_TEST="Aegie7beasha1aighoh4Ihi4ekoh1yee/test"',
		]);
	});

	it('finds a conflict when the longer path comes first in the list', () => {
		const config = defaultConfig();
		config.endpoints.form = 'shared/form';
		config.endpoints.webhook = 'shared';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_ENDPOINT_FORM="shared/form" overlaps N8N_ENDPOINT_WEBHOOK="shared"',
		]);
	});

	it.each([
		['N8N_PUBLIC_API_ENDPOINT', 'api', 'webhook', 'api'],
		['N8N_ENDPOINT_REST', 'rest', 'webhook', 'rest'],
		['N8N_ENDPOINT_AGENT_WEBHOOK', 'agent-webhook', 'form', 'agent-webhook'],
	] as const)('finds a webhook-style path equal to %s', (envVar, value, key, overlapping) => {
		const config = defaultConfig();
		config.endpoints[key] = overlapping;

		expect(findEndpointPathConflicts(config)).toEqual([
			expect.stringContaining(`${envVar}="${value}" overlaps`),
		]);
	});

	it('finds a webhook-style path under the versioned public API path', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'api/v1/hooks';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_PUBLIC_API_ENDPOINT="api" overlaps N8N_ENDPOINT_WEBHOOK="api/v1/hooks"',
		]);
	});

	it('ignores a webhook-style path next to the versioned public API path', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'api/hooks';

		expect(findEndpointPathConflicts(config)).toEqual([]);
	});

	it('ignores a REST path equal to the public API path, because the public API mounts under its version', () => {
		const config = defaultConfig();
		config.endpoints.rest = 'api';

		expect(findEndpointPathConflicts(config)).toEqual([]);
	});

	it('finds a REST path equal to the versioned public API path', () => {
		const config = defaultConfig();
		config.endpoints.rest = 'api/v1';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_ENDPOINT_REST="api/v1" overlaps N8N_PUBLIC_API_ENDPOINT="api"',
		]);
	});

	it('finds a webhook-style path under the REST path, because it registers before the REST routes', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'rest/workflows';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_ENDPOINT_REST="rest" overlaps N8N_ENDPOINT_WEBHOOK="rest/workflows"',
		]);
	});

	it('finds a path one segment under a waiting path', () => {
		const config = defaultConfig();
		config.endpoints.webhookWaiting = 'foo';
		config.endpoints.webhook = 'foo/bar';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_ENDPOINT_WEBHOOK="foo/bar" overlaps N8N_ENDPOINT_WEBHOOK_WAIT="foo"',
		]);
	});

	it('ignores a path two segments under a waiting path, because waiting routes match at most two segments', () => {
		const config = defaultConfig();
		config.endpoints.webhookWaiting = 'foo';
		config.endpoints.webhook = 'foo/bar/baz';

		expect(findEndpointPathConflicts(config)).toEqual([]);
	});

	it('finds paths that differ only in letter case', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'API';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_PUBLIC_API_ENDPOINT="api" overlaps N8N_ENDPOINT_WEBHOOK="API"',
		]);
	});

	it('finds every conflict', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'wh';
		config.endpoints.webhookTest = 'wh/test';
		config.endpoints.webhookWaiting = 'wh/wait';

		expect(findEndpointPathConflicts(config)).toEqual([
			'N8N_ENDPOINT_WEBHOOK="wh" overlaps N8N_ENDPOINT_WEBHOOK_WAIT="wh/wait"',
			'N8N_ENDPOINT_WEBHOOK="wh" overlaps N8N_ENDPOINT_WEBHOOK_TEST="wh/test"',
		]);
	});

	it('ignores values that share a prefix substring but not a path segment', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'api';
		config.publicApi.path = 'api-public';

		expect(findEndpointPathConflicts(config)).toEqual([]);
	});

	it('allows multi-segment values when no value is a path-segment prefix of another', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'a/prod';
		config.endpoints.webhookTest = 'a/test';

		expect(findEndpointPathConflicts(config)).toEqual([]);
	});
});

describe('findRootPathConflicts', () => {
	const rootPaths = [
		'/mcp-server/http',
		'/mcp-servers/:slug',
		'/scim/v2/Users',
		'/scim/v2/Users/:id',
		'/mcp-oauth/register',
		'/agent-webhook/:agentId/responses',
		'/:anything',
	];
	const defaultConfig = () => {
		Container.reset();
		return Container.get(GlobalConfig);
	};

	it('finds no conflicts in the default configuration', () => {
		expect(findRootPathConflicts(defaultConfig(), rootPaths)).toEqual([]);
	});

	it('finds a webhook-style path that hides a controller route under it', () => {
		const config = defaultConfig();
		config.endpoints.mcp = 'mcp-server';

		expect(findRootPathConflicts(config, rootPaths)).toEqual([
			'N8N_ENDPOINT_MCP="mcp-server" overlaps the n8n path "/mcp-server/http"',
		]);
	});

	it.each([
		['form', 'N8N_ENDPOINT_FORM'],
		['webhook', 'N8N_ENDPOINT_WEBHOOK'],
		['formWaiting', 'N8N_ENDPOINT_FORM_WAIT'],
		['webhookWaiting', 'N8N_ENDPOINT_WEBHOOK_WAIT'],
		['mcp', 'N8N_ENDPOINT_MCP'],
		['formTest', 'N8N_ENDPOINT_FORM_TEST'],
		['webhookTest', 'N8N_ENDPOINT_WEBHOOK_TEST'],
		['mcpTest', 'N8N_ENDPOINT_MCP_TEST'],
	] as const)('names %s as %s', (key, envVar) => {
		const config = defaultConfig();
		config.endpoints[key] = 'mcp-server';

		expect(findRootPathConflicts(config, rootPaths)).toEqual([
			`${envVar}="mcp-server" overlaps the n8n path "/mcp-server/http"`,
		]);
	});

	it('compares the path before the first parameter, and reports each path once', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'SCIM/v2/users';
		config.endpoints.form = 'mcp-servers';

		expect(findRootPathConflicts(config, rootPaths)).toEqual([
			'N8N_ENDPOINT_FORM="mcp-servers" overlaps the n8n path "/mcp-servers"',
			'N8N_ENDPOINT_WEBHOOK="SCIM/v2/users" overlaps the n8n path "/scim/v2/Users"',
		]);
	});

	it('ignores a webhook-style path under a controller route, because no route is hidden', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'mcp-server/hooks';

		expect(findRootPathConflicts(config, rootPaths)).toEqual([]);
	});

	it('ignores a controller route two segments under a waiting path, because waiting routes match at most two segments', () => {
		const config = defaultConfig();
		config.endpoints.webhookWaiting = 'scim';

		expect(findRootPathConflicts(config, rootPaths)).toEqual([]);
	});

	it('ignores the routes under the agent webhook path, which findEndpointPathConflicts checks', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'agent-webhook';

		expect(findRootPathConflicts(config, rootPaths)).toEqual([]);
	});
});
