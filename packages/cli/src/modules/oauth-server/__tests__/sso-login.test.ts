import type { ProtectedResource } from '@n8n/backend-services/auth';

import { brokeredTokenClaims, isSsoSession, requiresSsoLogin } from '../sso-login';

const resource = (acceptedSourceIds?: string[]) =>
	({
		...(acceptedSourceIds && { getAcceptedSourceIds: () => acceptedSourceIds }),
	}) as unknown as ProtectedResource;

describe('sso-login', () => {
	describe('requiresSsoLogin', () => {
		it('is true only when the resource accepts the sso source', () => {
			expect(requiresSsoLogin(resource(['sso']))).toBe(true);
			expect(requiresSsoLogin(resource(['n8n-internal']))).toBe(false);
			expect(requiresSsoLogin(resource())).toBe(false);
		});
	});

	describe('isSsoSession', () => {
		it('accepts the SAML and OIDC sign-ins only', () => {
			expect(isSsoSession('saml')).toBe(true);
			expect(isSsoSession('oidc')).toBe(true);
			expect(isSsoSession('email')).toBe(false);
			expect(isSsoSession('ldap')).toBe(false);
			expect(isSsoSession(undefined)).toBe(false);
		});
	});

	describe('brokeredTokenClaims', () => {
		it('names the sso source for an SSO-only resource and nothing otherwise', () => {
			expect(brokeredTokenClaims(resource(['sso']))).toEqual({ src: 'sso' });
			expect(brokeredTokenClaims(resource(['n8n-internal']))).toBeUndefined();
			expect(brokeredTokenClaims(undefined)).toBeUndefined();
		});
	});
});
