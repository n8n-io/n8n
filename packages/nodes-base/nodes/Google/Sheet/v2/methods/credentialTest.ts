import { parseGoogleScopes } from '@credentials/common/google/scopes';
import type {
	ICredentialsDecrypted,
	ICredentialTestFunctions,
	INodeCredentialTestResult,
} from 'n8n-workflow';

import { getGoogleAccessToken, googleServiceAccountScopes } from '../../../GenericFunctions';

export async function googleApiCredentialTest(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted,
): Promise<INodeCredentialTestResult> {
	const data = credential.data ?? {};

	// This test runs for every googleApi credential. Only HTTP Request setups have their own scopes.
	const configuredScopes =
		data.httpNode === true && typeof data.scopes === 'string' ? parseGoogleScopes(data.scopes) : [];
	const scopes =
		configuredScopes.length > 0 ? configuredScopes : googleServiceAccountScopes.sheetV2;

	try {
		const tokenRequest = await getGoogleAccessToken.call(this, data, 'sheetV2', scopes);
		if (!tokenRequest.access_token) {
			return {
				status: 'Error',
				message: 'Could not generate a token from your private key.',
			};
		}
	} catch (err) {
		return {
			status: 'Error',
			message: `Could not get an access token: ${err.message} (requested scopes: ${scopes.join(', ')})`,
		};
	}

	return {
		status: 'OK',
		message: 'Connection successful!',
	};
}
