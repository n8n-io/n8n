import type { AgentChatAccessEntry, AgentMessageIntegrationOrigin } from '@n8n/api-types';

export const CHAT_ACCESS_DENIED_NOTICE =
	'I do not have permission to chat here, please ask your administrator to enable access';

export interface ChatAccessConversation {
	threadId: string;
	raw?: unknown;
	origin?: AgentMessageIntegrationOrigin;
}

/** An unset list allows everyone. A set list requires a matching entry. */
export function matchesChatAllowlist(
	allowlist: readonly AgentChatAccessEntry[] | undefined,
	targets: Partial<Record<AgentChatAccessEntry['kind'], string | undefined>>,
): boolean {
	return allowlist === undefined || allowlist.some(({ kind, id }) => id === targets[kind]);
}
