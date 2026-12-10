import { AGENTS_N8N_CHAT_FLAG } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { computed } from 'vue';

import { AGENTS_N8N_CHAT_EXPERIMENT } from '@/app/constants/experiments';
import { usePostHog, waitForFeatureFlagsWithTimeout } from '@/app/stores/posthog.store';

import { useAgentsN8nChatFlag } from './useAgentsN8nChatFlag';

/*
 * n8n Chat variant C (AGENT-1630): agents leave Chat and talk on their own standalone page.
 * Anything that is not `variant-c` keeps the variant A / control behaviour. All the variant C
 * branching reads this file, so it is easy to remove once the experiment ends.
 */

function isVariantCSelected(): boolean {
	return usePostHog().getVariant(AGENTS_N8N_CHAT_FLAG) === AGENTS_N8N_CHAT_EXPERIMENT.variantC;
}

/** Whether the user is in variant C. Off while Agents is inactive or turned off, like variant A. */
export function useAgentsN8nChatVariantC() {
	const settingsStore = useSettingsStore();
	return {
		isVariantC: computed(() => settingsStore.isAgentsEnabled && isVariantCSelected()),
	};
}

export function n8nChatOriginLabelKey() {
	return useAgentsN8nChatVariantC().isVariantC.value
		? ('agentSessions.origin.n8nChatVariantC' as const)
		: ('agentSessions.origin.n8nChat' as const);
}

/*
 * Key helpers: variant C renames "n8n Chat" to "Chat" and "Disconnect" to "Remove" for Chat. Call
 * them where the text is built (a computed or a render), so they follow the flag once it resolves.
 */
const isVariantCNow = () => useAgentsN8nChatVariantC().isVariantC.value;

export const n8nChatChannelLabelKey = () =>
	isVariantCNow()
		? ('agents.channels.n8nChat.labelVariantC' as const)
		: ('agents.channels.n8nChat.label' as const);

export const n8nChatDescriptionKey = () =>
	isVariantCNow()
		? ('agents.channels.n8nChat.listDescriptionVariantC' as const)
		: ('agents.channels.n8nChat.listDescription' as const);

/** The channel setup card's save button: control reads "Make available", variant C "Connect". */
export const n8nChatConnectLabelKey = () =>
	isVariantCNow()
		? ('generic.connect' as const)
		: ('agents.channels.n8nChat.makeAvailable' as const);

export const n8nChatRemoveLabelKey = () =>
	isVariantCNow()
		? ('agents.chatChip.remove' as const)
		: ('agents.channels.n8nChat.makeUnavailable' as const);

/**
 * Whether agents appear in the Chat surfaces (recent chats, chat history, agent icons):
 * on for variant A, off for control and for variant C.
 */
export const useAgentsInChat = () => {
	const isFlagOn = useAgentsN8nChatFlag();
	return computed(() => isFlagOn.value && !isVariantCSelected());
};

export async function isAgentsN8nChatVariantCOnceEvaluated(): Promise<boolean> {
	await waitForFeatureFlagsWithTimeout(usePostHog(), 3000);
	return isVariantCSelected();
}
