import { getApiKeyScopesForRole } from '@/public-api-permissions.ee';

describe('getApiKeyScopesForRole', () => {
	test('returns no scopes for global:agent or global:chatUser', () => {
		expect(getApiKeyScopesForRole({ role: { slug: 'global:agent', scopes: [] } })).toEqual([]);
		expect(getApiKeyScopesForRole({ role: { slug: 'global:chatUser', scopes: [] } })).toEqual([]);
	});

	test('adds the personal project scopes for a role without global scopes', () => {
		expect(
			getApiKeyScopesForRole({ role: { slug: 'custom:empty', scopes: [] } }).length,
		).toBeGreaterThan(0);
	});

	test.each(['global:owner', 'global:admin', 'global:member', 'custom:empty'])(
		'allows %s to grant Preference transfer scopes',
		(slug) => {
			expect(getApiKeyScopesForRole({ role: { slug, scopes: [] } })).toEqual(
				expect.arrayContaining(['aiPreference:import', 'aiPreference:export']),
			);
		},
	);
});
