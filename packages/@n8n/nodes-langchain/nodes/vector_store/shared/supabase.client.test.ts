/**
 * Unmocked: supabase.test.ts stubs `@supabase/supabase-js` and can only
 * assert call shape. This file constructs a real client and checks that
 * no 30s GoTrue auto-refresh ticker is armed, and that PostgREST requests
 * obey the egress filter wired into the custom fetch.
 */
import type { NodeEgressFilter } from 'n8n-workflow';

import {
	allowAllEgressFilter,
	blockAllEgressFilter,
	startLoopbackJsonServer,
} from '../__tests__/egress-fixtures';
import { createSupabaseClient } from './supabase';

type AuthInternals = {
	autoRefreshTicker: NodeJS.Timeout | null;
	initialize: () => Promise<unknown>;
};

function getAuthInternals(client: { auth: object }): AuthInternals {
	return client.auth as AuthInternals;
}

describe('createSupabaseClient (real supabase-js)', () => {
	it('does not arm a 30s token-refresh ticker', async () => {
		const client = createSupabaseClient(
			{
				host: 'https://example.supabase.co',
				serviceRole: 'test-service-role-key',
			},
			allowAllEgressFilter,
		);

		await getAuthInternals(client).initialize();

		expect(getAuthInternals(client).autoRefreshTicker).toBeNull();
	});
});

describe('createSupabaseClient PostgREST requests and the egress filter', () => {
	let server: Awaited<ReturnType<typeof startLoopbackJsonServer>>;

	beforeEach(async () => {
		server = await startLoopbackJsonServer('[]');
	});

	afterEach(async () => {
		await server.close();
	});

	function clientFor(filter: NodeEgressFilter) {
		return createSupabaseClient(
			{
				host: `http://127.0.0.1:${server.port}`,
				serviceRole: 'test-service-role-key',
			},
			filter,
		);
	}

	it('sends requests from an allowed host', async () => {
		const client = clientFor(allowAllEgressFilter);

		const { error } = await client.from('documents').select('id');

		expect(error).toBeNull();
		expect(server.requests).toBeGreaterThan(0);
	});

	it('refuses a host the egress policy blocks', async () => {
		const client = clientFor(blockAllEgressFilter);

		const { data, error } = await client.from('documents').select('id');

		expect(data).toBeNull();
		// postgrest-js drops the fetch error's cause, but a transport refusal
		// still surfaces as a fetch failure, not as an HTTP error response
		expect(error?.message).toMatch(/fetch failed/i);
		expect(server.requests).toBe(0);
	});
});
