import { createHash, randomBytes } from 'node:crypto';

import type { OAuthClientCredential } from './database/entities/oauth-client-credential.entity';

/** A new client secret with 256 bits of randomness, safe for a hash check without a salt. */
export function generateClientSecret(): string {
	return randomBytes(32).toString('base64url');
}

/** The verifier of a `client_secret` credential: the hex SHA-256 hash of the secret. */
export function hashClientSecret(secret: string): string {
	return createHash('sha256').update(secret).digest('hex');
}

/** Why a credential can no longer log in. */
export type CredentialRefusal = 'credential-revoked' | 'credential-expired';

type CredentialState = Pick<OAuthClientCredential, 'revokedAt' | 'expiresAt'>;

/** Why the credential cannot log in at `now`, or `null` when it can. A revoke wins over an expiry. */
export function credentialRefusal(
	credential: CredentialState,
	now: Date,
): CredentialRefusal | null {
	if (credential.revokedAt !== null) return 'credential-revoked';
	if (credential.expiresAt !== null && credential.expiresAt <= now) return 'credential-expired';
	return null;
}

/** A credential can log in until it is revoked or until it expires. */
export function isCredentialUsable(credential: CredentialState, now: Date): boolean {
	return credentialRefusal(credential, now) === null;
}
