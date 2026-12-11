vi.mock('@supabase/supabase-js', () => ({
	createClient: vi.fn(),
}));

import { createClient } from '@supabase/supabase-js';
import type { NodeEgressFilter } from 'n8n-workflow';

import { createSupabaseClient } from './supabase';

const serverSideAuthOptions = {
	auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
};

const egressFilter = {} as NodeEgressFilter;

describe('createSupabaseClient', () => {
	it('creates a client with server-side auth options and a guarded fetch', () => {
		createSupabaseClient(
			{
				host: 'https://example.supabase.co',
				serviceRole: 'service-role-key',
			},
			egressFilter,
		);

		const [supabaseUrl, serviceRoleKey, options] = vi.mocked(createClient).mock.calls[0] ?? [];

		expect(supabaseUrl).toBe('https://example.supabase.co');
		expect(serviceRoleKey).toBe('service-role-key');
		expect(options?.auth).toEqual(serverSideAuthOptions.auth);

		// The credential host reaches PostgREST through the egress-guarded transport
		const globalOptions = (options as { global?: { fetch?: typeof fetch } } | undefined)?.global;
		expect(globalOptions?.fetch).toBeTypeOf('function');
	});
});
