/**
 * Unmocked: supabase.test.ts stubs `@supabase/supabase-js` and can only
 * assert call shape. This file constructs a real client and checks that
 * no 30s GoTrue auto-refresh ticker is armed, and that supabase-js puts the
 * configured schema on the wire (Accept-Profile on reads, Content-Profile on
 * writes).
 */
import { createSupabaseClient } from './supabase';

type AuthInternals = {
	autoRefreshTicker: NodeJS.Timeout | null;
	initialize: () => Promise<unknown>;
};

function getAuthInternals(client: { auth: object }): AuthInternals {
	return client.auth as AuthInternals;
}

const credentials = {
	host: 'https://example.supabase.co',
	serviceRole: 'test-service-role-key',
};

describe('createSupabaseClient (real supabase-js)', () => {
	it('does not arm a 30s token-refresh ticker (default schema)', async () => {
		const client = createSupabaseClient(credentials);

		await getAuthInternals(client).initialize();

		expect(getAuthInternals(client).autoRefreshTicker).toBeNull();
	});

	it('does not arm a 30s token-refresh ticker (custom schema)', async () => {
		const client = createSupabaseClient(credentials, 'myschema');

		await getAuthInternals(client).initialize();

		expect(getAuthInternals(client).autoRefreshTicker).toBeNull();
	});
});

/**
 * Wire-level guard: `createSupabaseClient` wires `global.fetch` to the shared
 * `aiClientFetch` wrapper. `aiClientFetch` calls the global `fetch`, so
 * stubbing `globalThis.fetch` intercepts the real request supabase-js builds.
 * These tests assert the profile headers that actually go on the wire.
 */
describe('createSupabaseClient wire-level schema headers', () => {
	const originalFetch = globalThis.fetch;

	type CapturedRequest = {
		url: string;
		method: string | undefined;
		headers: Headers;
	};

	function stubFetch(body: unknown = []) {
		const captured: CapturedRequest[] = [];
		const stub = (async (input: string | URL | Request, init?: RequestInit) => {
			const requestHeaders =
				init?.headers ?? (input instanceof Request ? input.headers : undefined);
			captured.push({
				url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
				method: init?.method ?? (input instanceof Request ? input.method : undefined),
				headers: new Headers(requestHeaders),
			});
			return new Response(JSON.stringify(body), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}) as typeof fetch;
		return { stub, captured };
	}

	afterEach(() => {
		globalThis.fetch = originalFetch;
	});

	it('sends Accept-Profile with the custom schema on a read RPC', async () => {
		const { stub, captured } = stubFetch();
		globalThis.fetch = stub;

		// `get: true` makes supabase-js issue a GET; PostgREST uses Accept-Profile
		// for GET/HEAD and Content-Profile for writes.
		await createSupabaseClient(credentials, 'myschema').rpc('match_documents', {}, { get: true });

		expect(captured).toHaveLength(1);
		expect(captured[0].headers.get('Accept-Profile')).toBe('myschema');
	});

	it('sends Content-Profile with the custom schema on an insert', async () => {
		const { stub, captured } = stubFetch();
		globalThis.fetch = stub;

		await createSupabaseClient(credentials, 'myschema').from('documents').insert({ id: 1 });

		expect(captured).toHaveLength(1);
		expect(captured[0].headers.get('Content-Profile')).toBe('myschema');
	});

	it('sends Accept-Profile: public on a read RPC with the default schema', async () => {
		const { stub, captured } = stubFetch();
		globalThis.fetch = stub;

		await createSupabaseClient(credentials).rpc('match_documents', {}, { get: true });

		expect(captured).toHaveLength(1);
		expect(captured[0].headers.get('Accept-Profile')).toBe('public');
	});

	it('sends Content-Profile: public on an insert with the default schema', async () => {
		const { stub, captured } = stubFetch();
		globalThis.fetch = stub;

		await createSupabaseClient(credentials).from('documents').insert({ id: 1 });

		expect(captured).toHaveLength(1);
		expect(captured[0].headers.get('Content-Profile')).toBe('public');
	});
});
