import { isEnvFeatureEnabled } from '@n8n/backend-common';

/**
 * Whether an SSO login reads the trusted source of the identity provider, and not the SSO
 * settings row. The source then decides if the login is valid.
 *
 * Off by default. Set `N8N_ENV_FEAT_SSO_TRUSTED_SOURCE=true` to turn it on. The flag is
 * temporary, so it is an `N8N_ENV_FEAT_` variable and not a documented `@Env` setting.
 */
export function isSsoLoginThroughTrustedSourceEnabled(): boolean {
	return isEnvFeatureEnabled('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE');
}

/**
 * Whether the OIDC settings give the SSO source to the triggers: the source gets the trigger
 * surface and the SSO client, so it shows in the trusted-source picker of the triggers.
 *
 * Off by default. Set `N8N_ENV_FEAT_SSO_TRUSTED_SOURCE_TRIGGERS=true` to turn it on. With the flag
 * off, the next OIDC save or start removes what the OIDC login gave the triggers before.
 */
export function isSsoSourceOnTriggersEnabled(): boolean {
	return isEnvFeatureEnabled('N8N_ENV_FEAT_SSO_TRUSTED_SOURCE_TRIGGERS');
}
