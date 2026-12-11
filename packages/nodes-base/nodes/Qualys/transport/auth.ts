import type { QualysCredential, QualysPlane } from './types';

/**
 * How a request authenticates, chosen by the node's Authentication field.
 *
 * - `client`: the `qualysApiClientApi` credential gets a token and n8n stores
 *   it in the credential. The node only names the credential.
 * - `basic`: the `qualysApi` credential sends the username and password with
 *   HTTP Basic, which the VMDR platform API accepts directly.
 */
export type AuthMode = 'client' | 'basic';

/** `authType` is set from the node's Authentication field when the credential is loaded. */
export function usesApiClient(credentials: QualysCredential): boolean {
	return credentials.authType === 'apiClient';
}

export function hasClient(credentials: QualysCredential): boolean {
	return Boolean(credentials.clientId?.trim() && credentials.clientSecret?.trim());
}

export function hasUser(credentials: QualysCredential): boolean {
	return Boolean(credentials.username?.trim() && credentials.password);
}

/** Whether the credential has the fields the selected method needs. */
export function isConfigured(credentials: QualysCredential, mode: AuthMode): boolean {
	return mode === 'client' ? hasClient(credentials) : hasUser(credentials);
}

export function selectAuthMode(credentials: QualysCredential, _plane: QualysPlane): AuthMode {
	return usesApiClient(credentials) ? 'client' : 'basic';
}

export function describeMissingAuth(credentials: QualysCredential): string {
	return usesApiClient(credentials)
		? 'The Qualys credential has no API client ID or secret.'
		: 'The Qualys credential has no username or password.';
}
