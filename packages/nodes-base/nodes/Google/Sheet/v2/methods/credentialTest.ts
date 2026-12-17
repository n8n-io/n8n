import type {
	ICredentialsDecrypted,
	ICredentialTestFunctions,
	INodeCredentialTestResult,
} from 'n8n-workflow';

import { parseGoogleScopes } from '../../../../../credentials/common/google/scopes';
import { getGoogleAccessToken, googleServiceAccountScopes } from '../../../GenericFunctions';

export async function googleApiCredentialTest(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted,
): Promise<INodeCredentialTestResult> {
	const data = credential.data ?? {};

	// With impersonation, Google checks domain-wide delegation against the requested scopes.
	const isHttpNodeCredential = data.httpNode === true;
	const rawScopes = typeof data.scopes === 'string' ? data.scopes : '';
	const parsedScopes = isHttpNodeCredential ? parseGoogleScopes(rawScopes) : [];
	const scopeOverride = parsedScopes.length > 0 ? parsedScopes : undefined;

	const service = scopeOverride ? undefined : 'sheetV2';

	try {
		const tokenRequest = await getGoogleAccessToken.call(this, data, service, scopeOverride);
		if (!tokenRequest.access_token) {
			return {
				status: 'Error',
				message: 'Could not generate a token from your private key.',
			};
		}
	} catch (err) {
		const attemptedScopes = (scopeOverride ?? googleServiceAccountScopes.sheetV2).join(', ');
		return {
			status: 'Error',
			message: `Private key validation failed: ${err.message} (requested scopes: ${attemptedScopes})`,
		};
	}

	return {
		status: 'OK',
		message: 'Connection successful!',
	};
}
