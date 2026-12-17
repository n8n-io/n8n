import type { TrustedSourceConfigV1 } from '../../trusted-source-config';
import type { StoredBeforeSubIdentity } from './stored-document';

/**
 * A v1 document as a row stored it before the sub-identity settings existed. The migration-chain
 * test harness uses it.
 */
export const trustedSourceConfigV1Fixture = {
	version: 1,
	authentication: {
		type: 'oauth2',
		discovery: { mode: 'auto' },
		keys: { kind: 'jwks-uri' },
		verification: { mode: 'jwt' },
		algorithms: ['RS256', 'ES256'],
		allowedTokenTypes: ['at+jwt', 'application/at+jwt'],
		missingTokenType: 'reject',
		maxTokenLifetimeSeconds: 3600,
		clockSkewSeconds: 30,
	},
	surfaces: { 'public-api': { audiences: ['n8n'] } },
	identity: {
		subject: 'binding',
		claimMapping: {
			subject: 'sub',
			email: 'email',
			emailVerified: 'email_verified',
			displayName: 'name',
			clientId: 'client_id',
			scopes: 'scope',
		},
		linkByEmail: 'verified-only',
		provision: { human: 'off' },
		roleMapping: { mode: 'off', instanceRoleRules: [], projectRoleRules: [] },
	},
} satisfies StoredBeforeSubIdentity<TrustedSourceConfigV1>;
