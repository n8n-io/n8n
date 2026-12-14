import type { CredentialsOverwrites } from '@/credentials-overwrites';

import { getExternalSecretExpressionPaths } from './external-secrets.utils';

/**
 * Describes the data of a credential for the `credentials-created` and `credentials-updated`
 * events, so that every path that saves a credential records the same flags.
 */
export function getCredentialEventFlags(
	credentialsOverwrites: CredentialsOverwrites,
	type: string,
	data: Record<string, unknown>,
) {
	return {
		usesExternalSecrets: getExternalSecretExpressionPaths(data).length > 0,
		jweEnabled: data.jweEnabled === true,
		supportsManagedAuth: credentialsOverwrites.supportsManagedAuth(type),
		usesManagedAuth: credentialsOverwrites.usesManagedAuth(type, data),
		managedAppVersion: credentialsOverwrites.getManagedAppVersion(type, data),
	};
}
