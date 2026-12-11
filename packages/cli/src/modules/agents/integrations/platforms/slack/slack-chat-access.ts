import type { AgentIntegrationConfig } from '@n8n/api-types';
import { isRecord } from '@n8n/utils/is-record';

import { isIntegrationOfType } from '../../../utils/agent-channel';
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
	conversation: ChatAccessConversation & { isOneToOneDm?: boolean },
): boolean {
	const allowlist = isIntegrationOfType(integration, 'slack')
		? integration.settings?.chatAllowlist
		: undefined;
	if (allowlist === undefined) return true;
	if (conversation.isOneToOneDm ?? conversation.threadId.startsWith('slack:D')) return true;

	// An allowed identity can mention the agent in a shared space, but cannot
	// enable automatic replies for the entire thread.
	return matchesChatAllowlist(allowlist, {
		conversation: getSlackChatAccessConversationId(conversation),
	});
}
