import { describe, expect, it, vi } from 'vitest';

import { SupabaseVectorStore } from '../vector-stores/supabase';

type AuthInternals = {
	autoRefreshTicker: NodeJS.Timeout | null;
	initialize: () => Promise<unknown>;
};

function getAuthInternals(client: { auth: object }): AuthInternals {
	return client.auth as AuthInternals;
}

describe('SupabaseVectorStore client options', () => {
	it('does not arm a 30s token-refresh ticker', async () => {
		const store = new SupabaseVectorStore('test-store', {
			url: 'https://example.supabase.co',
			apiKey: 'service-role-key',
			tableName: 'docs',
		});

		const client = await (
			store as unknown as {
				getClient(): Promise<{ auth: object }>;
			}
		).getClient();

		await getAuthInternals(client).initialize();

		expect(getAuthInternals(client).autoRefreshTicker).toBeNull();
	});

	it('routes PostgREST requests through the caller-supplied fetch', async () => {
		const guardedFetch = vi.fn<typeof fetch>(
			async () =>
				new Response('[]', {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
		);

		const store = new SupabaseVectorStore(
			'test-store',
			{
				url: 'https://example.supabase.co',
				apiKey: 'service-role-key',
				tableName: 'docs',
			},
			guardedFetch,
		);

		const results = await store.query([0.1, 0.2], { topK: 1 });

		expect(results).toEqual([]);
		expect(guardedFetch).toHaveBeenCalledTimes(1);
		const [input] = vi.mocked(guardedFetch).mock.calls[0];
		const requestUrl =
			typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		expect(requestUrl).toContain('/rest/v1/rpc/match_documents');
	});
});
