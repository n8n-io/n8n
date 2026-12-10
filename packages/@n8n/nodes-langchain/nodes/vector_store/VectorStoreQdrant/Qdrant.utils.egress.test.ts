/**
 * Unmocked: Qdrant.utils.test.ts stubs `@qdrant/js-client-rest` and can only
 * assert constructor args. This file builds a real client through the patched
 * SDK and checks that dispatched requests obey the egress filter wired into
 * the custom dispatcher.
 */
import type { NodeEgressFilter } from 'n8n-workflow';

import {
	allowAllEgressFilter,
	blockAllEgressFilter,
	startLoopbackJsonServer,
} from '../__tests__/egress-fixtures';
import { createQdrantClient } from './Qdrant.utils';

describe('createQdrantClient requests and the egress filter', () => {
	let server: Awaited<ReturnType<typeof startLoopbackJsonServer>>;

	beforeEach(async () => {
		server = await startLoopbackJsonServer('{"result": {"collections": []}}');
	});

	afterEach(async () => {
		await server.close();
	});

	function clientFor(filter: NodeEgressFilter) {
		return createQdrantClient(
			{ qdrantUrl: `http://127.0.0.1:${server.port}`, apiKey: 'test-api-key' },
			filter,
		);
	}

	it('sends requests from an allowed host', async () => {
		const client = clientFor(allowAllEgressFilter);

		const response = await client.getCollections();

		expect(response.collections).toEqual([]);
		expect(server.requests).toBeGreaterThan(0);
	});

	it('refuses a host the egress policy blocks', async () => {
		const client = clientFor(blockAllEgressFilter);

		await expect(client.getCollections()).rejects.toThrow();
		expect(server.requests).toBe(0);
	});
});
