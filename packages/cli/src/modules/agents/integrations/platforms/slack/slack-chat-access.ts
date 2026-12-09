import type { AgentIntegrationConfig } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import { matchesChatAllowlist, type ChatAccessConversation } from '../../channel-chat-access';

export function getSlackChatAccessConversationId(
	conversation?: ChatAccessConversation,
): string | undefined {
	if (!conversation) return undefined;
	const { threadId, raw, origin } = conversation;
	const isDirect =
		(isRecord(raw) && (raw.channel_type === 'im' || raw.channel_type === 'mpim')) ||
		(origin?.type === 'slack' && origin.conversationKind !== 'channel');
	if (isDirect) return undefined;
	return /^slack:([CG][^:]*)(?::|$)/.exec(threadId)?.[1];
}

export function canSubscribeToSlackThread(
	integration: AgentIntegrationConfig | undefined,
	conversation: ChatAccessConversation & { isOneToOneDm: boolean },
): boolean {
	if (integration?.type !== 'slack' || conversation.isOneToOneDm) return true;

	// An allowed identity can mention the agent in a shared space, but cannot
	// enable automatic replies for the entire thread.
	return matchesChatAllowlist(integration.settings?.chatAllowlist, {
		conversation: getSlackChatAccessConversationId(conversation),
	});
}
