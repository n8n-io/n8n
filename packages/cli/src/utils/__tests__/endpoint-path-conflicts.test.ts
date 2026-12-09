import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';

import { findEndpointPathConflicts } from '../endpoint-path-conflicts';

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

	it('ignores a webhook-style path under the REST path, because REST has no catch-all route', () => {
		const config = defaultConfig();
		config.endpoints.webhook = 'rest/hooks';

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
