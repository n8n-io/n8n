import { useRoute } from 'vue-router';

import type { CredentialFetchScope } from '@/features/credentials/credentials.types';

/**
 * The credential scope of an agent: the project's credentials, plus the ones
 * shared with the agent's account that the current user can use too.
 */
export function agentCredentialScope(projectId: string, agentId?: unknown): CredentialFetchScope {
	return {
		projectId,
		forAgent: true,
		...(typeof agentId === 'string' && agentId ? { agentId } : {}),
	};
}

/** `agentCredentialScope` for the agent of the current route. */
export function useAgentCredentialScope() {
	const route = useRoute();
	return (projectId: string) => agentCredentialScope(projectId, route?.params?.agentId);
}
