import type { CredentialsEntity } from '@n8n/db';
import type { ICredentialDataDecryptedObject } from 'n8n-workflow';

import type { CredentialsHelper } from '@/credentials-helper';
import type { PolicyActor } from '@/policy/policy-enforcement-backend';

/**
 * Decrypts a credential for an agent the way a workflow node gets it: defaults
 * and overwrites applied, and expressions such as an external secret resolved.
 * A plain decrypt would hand the expression text to the provider instead.
 *
 * `actor` is who the credential policy judges. Without it, the user in `scope`.
 */
export async function decryptAgentCredential(
	credentialsHelper: CredentialsHelper,
	credential: Pick<CredentialsEntity, 'id' | 'name' | 'type'>,
	scope: { projectId: string; userId?: string },
	actor?: PolicyActor,
): Promise<ICredentialDataDecryptedObject> {
	// Load lazily because the execution stack imports the agent module.
	// eslint-disable-next-line import-x/no-cycle
	const { getBase } = await import('@/workflow-execute-additional-data.js');
	const additionalData = await getBase(scope);

	const nodeCredentials = { id: credential.id, name: credential.name };

	// Agents have no workflow execution context for dynamic credential resolution.
	if (!actor) {
		return await credentialsHelper.getDecrypted(
			additionalData,
			nodeCredentials,
			credential.type,
			'internal',
		);
	}
	return await credentialsHelper.getDecrypted(
		additionalData,
		nodeCredentials,
		credential.type,
		'internal',
		undefined,
		undefined,
		undefined,
		{ actor },
	);
}
