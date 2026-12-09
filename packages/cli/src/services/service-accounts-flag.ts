import { isEnvFeatureEnabled } from '@n8n/backend-common';

/**
 * Whether the service accounts feature is on. This is the one switch for the
 * feature: each backend entry checks it, and the UI reads the result from the
 * frontend settings, so the API and the UI always agree.
 *
 * Off by default. Set `N8N_ENV_FEAT_SERVICE_ACCOUNTS=true` to turn it on. The
 * flag is temporary, so it is an `N8N_ENV_FEAT_` variable and not a documented
 * `@Env` setting.
 *
 * Independent of `N8N_AGENTS_SERVICE_ACCOUNTS_ENABLED`, which controls the
 * service accounts of agents.
 */
export function isServiceAccountsFeatureEnabled(): boolean {
	return isEnvFeatureEnabled('N8N_ENV_FEAT_SERVICE_ACCOUNTS');
}
