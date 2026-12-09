import type { OperationContext, User } from '@n8n/db';

import type { CredentialsService } from '@/credentials/credentials.service';

import { AgentsCredentialProvider } from '../adapters/agents-credential-provider';

export function createAgentCredentialProvider(
	credentialsService: CredentialsService,
	projectId: string,
	user?: User,
	agentId?: string,
	ctx?: OperationContext,
	grantedCredentialIds?: () => Promise<Set<string>>,
): AgentsCredentialProvider {
	return new AgentsCredentialProvider(
		credentialsService,
		projectId,
		user,
		agentId,
		ctx,
		grantedCredentialIds,
	);
}
