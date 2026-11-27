import type { ProtectedResource } from '@n8n/backend-services/auth';
import type { AuthProviderType } from '@n8n/db';
import { SSO_TRUSTED_SOURCE_ID } from '@n8n/inbound-auth';

/**
 * A trigger that accepts only the built-in `sso` source wants its visitors to sign in through
 * the company SSO. The authorize step then insists on an SSO session, and the token n8n mints
 * for the grant names that source in `src`, so the inbound pipeline verifies it as `sso`.
 */
export const requiresSsoLogin = (resource: ProtectedResource): boolean =>
	(resource.getAcceptedSourceIds?.() ?? []).includes(SSO_TRUSTED_SOURCE_ID);

export const isSsoSession = (authMethod: AuthProviderType | undefined): boolean =>
	authMethod === 'saml' || authMethod === 'oidc';

/** Extra access-token claims for a grant on an SSO-only resource. */
export const brokeredTokenClaims = (
	resource: ProtectedResource | undefined,
): Record<string, string> | undefined =>
	resource && requiresSsoLogin(resource) ? { src: SSO_TRUSTED_SOURCE_ID } : undefined;
