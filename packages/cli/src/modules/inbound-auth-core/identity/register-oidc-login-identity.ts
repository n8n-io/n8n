import { isEnvFeatureEnabled } from '@n8n/backend-common';
import { Container } from '@n8n/di';

import { OidcLoginIdentityProvider } from './oidc-login-identity.provider';
import { SsoLoginIdentityProxy } from './sso-login-identity.proxy';

/** Called by the SSO OIDC module, which owns the login rules this provider applies. */
export function registerOidcLoginIdentity(): void {
	if (!isEnvFeatureEnabled('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE')) return;
	Container.get(SsoLoginIdentityProxy).registerProvider(
		'oidc',
		Container.get(OidcLoginIdentityProvider),
	);
}
