import { SERVICE_ACCOUNT_ALLOWED_SCOPES } from '../constants.ee';
import {
	BASELINE_INSTANCE_SCOPES,
	GLOBAL_CUSTOM_ROLE_SCOPES,
	MANDATORY_INSTANCE_SCOPES,
} from '../roles/custom-role-scopes.ee';
import type { Scope } from '../types.ee';

/**
 * The scopes that a custom global role can hold, but a service account must not.
 * Each entry is a decision: keep the reason next to it.
 */
const EXCLUDED_SCOPES: readonly Scope[] = [
	// Managing people
	'user:create',
	'user:update',
	'user:delete',
	'user:changeRole',
	'user:changeLocale',
	'user:resetPassword',
	'user:generateInviteLink',
	'user:enforceMfa',
	// Managing roles
	'role:manage',
	'role:manageProject',
	// A service account never holds an API key
	'apiKey:create',
	'apiKey:update',
	'apiKey:manage',
	'mcpApiKey:create',
	'mcpApiKey:rotate',
	// The sign-in setup decides who can log in
	'saml:manage',
	'ldap:manage',
];

/** Every scope that a custom global role can hold. Other scopes are refused when a role is saved. */
const customRoleScopes = new Set<Scope>([
	...GLOBAL_CUSTOM_ROLE_SCOPES,
	...BASELINE_INSTANCE_SCOPES,
	...MANDATORY_INSTANCE_SCOPES,
]);

const allowed = new Set<Scope>(SERVICE_ACCOUNT_ALLOWED_SCOPES);

describe('SERVICE_ACCOUNT_ALLOWED_SCOPES', () => {
	// When this fails, a custom role can hold a new scope. Decide if a service account may hold it:
	// add it to SERVICE_ACCOUNT_ALLOWED_SCOPES, or to EXCLUDED_SCOPES above with the reason.
	it('classifies every scope that a custom global role can hold', () => {
		const unclassified = [...customRoleScopes].filter(
			(scope) => !allowed.has(scope) && !EXCLUDED_SCOPES.includes(scope),
		);

		expect(unclassified).toEqual([]);
	});

	it('does not allow a scope that is excluded', () => {
		expect(EXCLUDED_SCOPES.filter((scope) => allowed.has(scope))).toEqual([]);
	});

	it('allows the scopes that every custom role holds, so that a custom role can qualify', () => {
		const mandatory = [...BASELINE_INSTANCE_SCOPES, ...MANDATORY_INSTANCE_SCOPES];

		expect(mandatory.filter((scope) => !allowed.has(scope))).toEqual([]);
	});

	it('allows only scopes that a custom global role can hold', () => {
		expect(SERVICE_ACCOUNT_ALLOWED_SCOPES.filter((scope) => !customRoleScopes.has(scope))).toEqual(
			[],
		);
	});

	it('never allows a scope to manage service accounts', () => {
		expect(
			SERVICE_ACCOUNT_ALLOWED_SCOPES.filter((scope) => scope.startsWith('serviceAccount:')),
		).toEqual([]);
	});
});
