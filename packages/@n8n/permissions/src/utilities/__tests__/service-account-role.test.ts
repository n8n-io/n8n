import { SERVICE_ACCOUNT_ALLOWED_SCOPES } from '../../constants.ee';
import { getRoleScopes } from '../get-role-scopes.ee';
import { checkServiceAccountRole } from '../service-account-role.ee';

describe('checkServiceAccountRole', () => {
	test('allows the member role, although it holds scopes outside the allowed list', () => {
		const scopes = getRoleScopes('global:member');
		const allowed: readonly string[] = SERVICE_ACCOUNT_ALLOWED_SCOPES;
		// The premise of the built-in branch: a check of the scopes alone would refuse member.
		expect(scopes.some((scope) => !allowed.includes(scope))).toBe(true);

		expect(checkServiceAccountRole({ slug: 'global:member', scopes })).toEqual({ ok: true });
	});

	test.each(['global:owner', 'global:admin', 'global:agent', 'global:chatUser', 'project:admin'])(
		'refuses the built-in role %s, also with no scope',
		(slug) => {
			expect(checkServiceAccountRole({ slug, scopes: [] })).toEqual({
				ok: false,
				reason: 'built-in',
			});
		},
	);

	test.each([
		['no scope', []],
		['allowed scopes only', ['tag:read', 'variable:read']],
		['every allowed scope', [...SERVICE_ACCOUNT_ALLOWED_SCOPES]],
	])('allows a custom role with %s', (_label, scopes) => {
		expect(checkServiceAccountRole({ slug: 'global:integration', scopes })).toEqual({ ok: true });
	});

	test('refuses a custom role and names each scope that a service account cannot have', () => {
		expect(
			checkServiceAccountRole({
				slug: 'global:integration',
				scopes: ['tag:read', 'user:create', 'apiKey:manage'],
			}),
		).toEqual({ ok: false, reason: 'scopes', scopes: ['user:create', 'apiKey:manage'] });
	});
});
