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
