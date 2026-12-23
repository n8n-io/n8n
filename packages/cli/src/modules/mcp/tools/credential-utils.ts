import type { CredentialsFinderService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import { CREDENTIAL_EMPTY_VALUE, type ICredentialDataDecryptedObject } from 'n8n-workflow';

import type { CredentialsService } from '@/credentials/credentials.service';

export const readCredentialDataForEditor = async (
	user: User,
	credentialId: string | null | undefined,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
): Promise<{ data: ICredentialDataDecryptedObject } | null> => {
	if (!credentialId) return null;

	try {
		const credential = await credentialsFinderService.findCredentialForUser(credentialId, user, [
			'credential:read',
			'credential:update',
		]);
		if (!credential) return null;
		return { data: await credentialsService.decrypt(credential) };
	} catch {
		return null;
	}
};

/**
 * Reads the account that a credential signs in as, for example a Slack user ID. The value is a
 * label from the service, so it survives redaction. `undefined` when the grant cannot read
 * credentials.
 *
 * An email address is personal data that the client did not ask for, so the reader omits it.
 */
export function createAccountReader(
	user: User,
	allowedToolNames: Set<string> | undefined,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
) {
	if (allowedToolNames && !allowedToolNames.has('list_credentials')) return undefined;
	return async (id: string): Promise<string | undefined> => {
		const credential = await readCredentialDataForEditor(
			user,
			id,
			credentialsService,
			credentialsFinderService,
		);
		const account = credential?.data.accountIdentifier;
		return typeof account === 'string' && account && !account.includes('@') ? account : undefined;
	};
}

/**
 * Tells whether a credential can authenticate now. A user can save an OAuth credential and then
 * cancel the sign-in, so an ID is not proof of a connection.
 *
 * The rules are the same as on the connect page (`ConnectAccountsView`). A credential that the
 * user cannot edit counts as connected, because its state is not known. A deleted one does not.
 */
export function createConnectionReader(
	user: User,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
) {
	return async (id: string): Promise<boolean> => {
		const credential = await credentialsFinderService.findCredentialForUser(id, user, [
			'credential:read',
		]);
		if (!credential) return (await credentialsFinderService.findById(id)) !== null;
		if (!credentialsService.isOAuthCredentialType(credential.type)) return true;

		if (credential.isResolvable) {
			const connection: { id: string; isResolvable: boolean; connectedByMe?: boolean } = {
				id,
				isResolvable: true,
			};
			await credentialsService.populateConnectedByMe([connection], user);
			return connection.connectedByMe !== false;
		}

		const editable = await readCredentialDataForEditor(
			user,
			id,
			credentialsService,
			credentialsFinderService,
		);
		if (!editable) return true;

		const { grantType, oauthTokenData } = editable.data;
		// Other grants get a token without a user sign-in.
		if (grantType && !['authorizationCode', 'pkce'].includes(String(grantType))) return true;
		return Boolean(oauthTokenData) && oauthTokenData !== CREDENTIAL_EMPTY_VALUE;
	};
}

export function createHttpPolicyReader(
	user: User,
	allowedToolNames: Set<string> | undefined,
	credentialsService: CredentialsService,
	credentialsFinderService: CredentialsFinderService,
) {
	if (allowedToolNames && !allowedToolNames.has('list_credentials')) return undefined;
	return async (id: string) => {
		const credential = await readCredentialDataForEditor(
			user,
			id,
			credentialsService,
			credentialsFinderService,
		);
		if (!credential) return null;
		const { allowedHttpRequestDomains: mode, allowedDomains } = credential.data;
		return { mode, allowedDomains };
	};
}
