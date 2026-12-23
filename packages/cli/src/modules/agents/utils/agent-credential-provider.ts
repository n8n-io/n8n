import type { OperationContext, User } from '@n8n/db';

import type { CredentialsService } from '@/credentials/credentials.service';

import { AgentsCredentialProvider } from '../adapters/agents-credential-provider';

export function createAgentCredentialProvider(
	credentialsService: CredentialsService,
	projectId: string,
	user?: User,
	agentId?: string,
	ctx?: OperationContext,
	/** Personal-route fallback for a published run that has no interactive user. */
	actingUserId?: string,
): AgentsCredentialProvider {
	return new AgentsCredentialProvider(
		credentialsService,
		projectId,
		user,
		agentId,
		ctx,
		actingUserId,
	);
}
