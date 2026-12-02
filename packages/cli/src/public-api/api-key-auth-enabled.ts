import { LicenseState } from '@n8n/backend-common';
import { GlobalConfig } from '@n8n/config';
import { Container } from '@n8n/di';

/**
 * Whether API-key (token) based authentication is accepted on the public API.
 * Public API routes are always registered regardless of this flag — the UI
 * authenticates against them with the user's session cookie instead, which
 * must keep working even when token-based access is disabled.
 */
export function isApiKeyAuthEnabled(
	globalConfig = Container.get(GlobalConfig),
	licenseState = Container.get(LicenseState),
): boolean {
	return !globalConfig.publicApi.disabled && !licenseState.isAPIDisabled();
}
