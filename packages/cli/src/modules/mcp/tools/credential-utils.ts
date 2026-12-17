import type { CredentialsFinderService } from '@n8n/backend-services';
import type { User } from '@n8n/db';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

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
