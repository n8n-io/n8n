import type { OperationContext, User } from '@n8n/db';

import type { CredentialsService } from '@/credentials/credentials.service';

import { AgentsCredentialProvider } from '../adapters/agents-credential-provider';

export function createAgentCredentialProvider(
	credentialsService: CredentialsService,
	projectId: string,
	user?: User,
	agentId?: string,
	ctx?: OperationContext,
	/** The account a published run acts as. The provider then lists only its connected credentials. */
	agentAccountId?: string,
): AgentsCredentialProvider {
	return new AgentsCredentialProvider(
		credentialsService,
		projectId,
		user,
		agentId,
		ctx,
		agentAccountId,
	);
}
