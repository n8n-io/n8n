import { isEnvFeatureEnabled } from '@n8n/backend-common';

/**
 * Whether the custom fields feature is on. The backend checks this flag, and the UI
 * reads the result from the module settings.
 *
 * Off by default. Set `N8N_ENV_FEAT_CUSTOM_FIELDS=true` to turn it on. The
 * flag is temporary, so it is an `N8N_ENV_FEAT_` variable and not a documented
 * `@Env` setting.
 */
export function isCustomFieldsFeatureEnabled(): boolean {
	return isEnvFeatureEnabled('N8N_ENV_FEAT_CUSTOM_FIELDS');
}
