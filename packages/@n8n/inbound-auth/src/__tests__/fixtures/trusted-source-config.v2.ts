import type { TrustedSourceConfigV2 } from '../../trusted-source-config';

/** A fully-specified v2 document, used by the migration-chain test harness. */
export const trustedSourceConfigV2Fixture = {
	version: 2,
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
		provision: { person: 'off' },
		roleMapping: { mode: 'off', instanceRoleRules: [], projectRoleRules: [] },
	},
} satisfies TrustedSourceConfigV2;
