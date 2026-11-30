import { N8N_CHAT_INTEGRATION_TYPE, type ChatIntegrationDescriptor } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { useAgentsN8nChatFlag } from '../../composables/useAgentsN8nChatFlag';
import { useAgentsN8nChatVariantC } from '../../composables/useAgentsN8nChatVariantC';

/**
 * n8n Chat is an internal integration: the catalog endpoint never lists it, so
 * the channel list, the builder chips and the status fetches add it here,
 * first in the list and only while its feature flag is on.
 */
export function useN8nChatChannel() {
	const i18n = useI18n();
	const isEnabled = useAgentsN8nChatFlag();
	const { isVariantC } = useAgentsN8nChatVariantC();
	const descriptor = computed<ChatIntegrationDescriptor>(() => ({
		type: N8N_CHAT_INTEGRATION_TYPE,
		// Variant C renames "n8n Chat" to "Chat".
		label: i18n.baseText(
			isVariantC.value ? 'agents.channels.n8nChat.labelVariantC' : 'agents.channels.n8nChat.label',
		),
		icon: 'message-square',
		credentialTypes: [],
	}));

	function withN8nChat(integrations: ChatIntegrationDescriptor[]): ChatIntegrationDescriptor[] {
		return isEnabled.value ? [descriptor.value, ...integrations] : integrations;
	}

	return { isEnabled, withN8nChat };
}
