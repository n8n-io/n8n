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
