import { Container } from '@n8n/di';

import { GlobalConfig, findEndpointPathConflicts } from '../src/index';

describe('findEndpointPathConflicts', () => {
	const baseEndpoints = () => {
		Container.reset();
		return Container.get(GlobalConfig).endpoints;
	};

	it('finds no conflicts in the default configuration', () => {
		const endpoints = baseEndpoints();

		expect(findEndpointPathConflicts(endpoints, 'api')).toEqual([]);
	});

	it('finds a test endpoint that the production endpoint path-segment-prefixes', () => {
		const endpoints = baseEndpoints();
		endpoints.webhook = 'Aegie7beasha1aighoh4Ihi4ekoh1yee';
		endpoints.webhookTest = 'Aegie7beasha1aighoh4Ihi4ekoh1yee/test';

		expect(findEndpointPathConflicts(endpoints, 'api')).toEqual([
			'N8N_ENDPOINT_WEBHOOK="Aegie7beasha1aighoh4Ihi4ekoh1yee" overlaps N8N_ENDPOINT_WEBHOOK_TEST="Aegie7beasha1aighoh4Ihi4ekoh1yee/test"',
		]);
	});

	it('finds a conflict when the longer path comes first in the list', () => {
		const endpoints = baseEndpoints();
		endpoints.form = 'shared/form';
		endpoints.webhook = 'shared';

		expect(findEndpointPathConflicts(endpoints, 'api')).toEqual([
			'N8N_ENDPOINT_FORM="shared/form" overlaps N8N_ENDPOINT_WEBHOOK="shared"',
		]);
	});

	it.each([
		['N8N_PUBLIC_API_ENDPOINT', 'api', 'webhook', 'api'],
		['N8N_ENDPOINT_REST', 'rest', 'webhook', 'rest'],
		['N8N_ENDPOINT_AGENT_WEBHOOK', 'agent-webhook', 'form', 'agent-webhook'],
	] as const)('finds a webhook-style path equal to %s', (envVar, value, key, overlapping) => {
		const endpoints = baseEndpoints();
		endpoints[key] = overlapping;

		expect(findEndpointPathConflicts(endpoints, 'api')).toEqual([
			expect.stringContaining(`${envVar}="${value}" overlaps`),
		]);
	});

	it('finds paths that differ only in letter case', () => {
		const endpoints = baseEndpoints();
		endpoints.webhook = 'API';

		expect(findEndpointPathConflicts(endpoints, 'api')).toEqual([
			'N8N_PUBLIC_API_ENDPOINT="api" overlaps N8N_ENDPOINT_WEBHOOK="API"',
		]);
	});

	it('finds every conflict', () => {
		const endpoints = baseEndpoints();
		endpoints.webhook = 'wh';
		endpoints.webhookTest = 'wh/test';
		endpoints.webhookWaiting = 'wh/wait';

		expect(findEndpointPathConflicts(endpoints, 'api')).toEqual([
			'N8N_ENDPOINT_WEBHOOK="wh" overlaps N8N_ENDPOINT_WEBHOOK_WAIT="wh/wait"',
			'N8N_ENDPOINT_WEBHOOK="wh" overlaps N8N_ENDPOINT_WEBHOOK_TEST="wh/test"',
		]);
	});

	it('ignores values that share a prefix substring but not a path segment', () => {
		const endpoints = baseEndpoints();
		endpoints.webhook = 'api';

		expect(findEndpointPathConflicts(endpoints, 'api-public')).toEqual([]);
	});

	it('allows multi-segment values when no value is a path-segment prefix of another', () => {
		const endpoints = baseEndpoints();
		endpoints.webhook = 'a/prod';
		endpoints.webhookTest = 'a/test';

		expect(findEndpointPathConflicts(endpoints, 'api')).toEqual([]);
	});
});
