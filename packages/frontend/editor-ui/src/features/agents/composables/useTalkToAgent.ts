import { useRootStore } from '@n8n/stores/useRootStore';
import { useRouter } from 'vue-router';

import { AGENT_N8N_CHAT_VIEW } from '../constants';
import { getAgentVersion } from './useAgentApi';
import { useAgentsN8nChatVariantC } from './useAgentsN8nChatVariantC';

// A published version never changes, so whether it includes Chat is read once per version.
const publishedVersionServesChat = new Map<string, Promise<boolean>>();

/**
 * Entry point to the standalone agent chat page (n8n Chat variant C): the agent talks
 * in its own tab, outside the n8n interface. Only variant C shows the entry points,
 * everything else keeps talking to agents from the New chat tab.
 */
export function useTalkToAgent() {
	const router = useRouter();
	const rootStore = useRootStore();
	const { isVariantC } = useAgentsN8nChatVariantC();

	function agentChatHref(agentId: string): string {
		return router.resolve({ name: AGENT_N8N_CHAT_VIEW, params: { agentId } }).href;
	}

	function openAgentChat(agentId: string): void {
		window.open(agentChatHref(agentId), '_blank', 'noopener,noreferrer');
	}

	/** Whether the published version includes Chat, so the chat page can serve it. */
	async function doesPublishedVersionServeChat(
		projectId: string,
		agentId: string,
		versionId: string,
	): Promise<boolean> {
		const key = `${agentId}:${versionId}`;
		let result = publishedVersionServesChat.get(key);
		if (!result) {
			result = getAgentVersion(rootStore.restApiContext, projectId, agentId, versionId).then(
				(version) => version.includesN8nChat === true,
			);
			publishedVersionServesChat.set(key, result);
			// A failed read is not cached, so the next try asks again.
			result.catch(() => publishedVersionServesChat.delete(key));
		}
		return await result.catch(() => false);
	}

	/**
	 * Opens the chat page only when the published version can serve it. The tab opens
	 * first, as browsers block `window.open` after an await. Returns whether it opened.
	 */
	async function openPublishedAgentChat(
		projectId: string,
		agentId: string,
		versionId: string,
	): Promise<boolean> {
		const tab = window.open('', '_blank');
		if (tab) tab.opener = null;
		const serves = await doesPublishedVersionServeChat(projectId, agentId, versionId);
		if (serves && tab) {
			tab.location.href = agentChatHref(agentId);
		} else {
			tab?.close();
		}
		return serves;
	}

	return {
		isTalkToAgentEnabled: isVariantC,
		agentChatHref,
		openAgentChat,
		doesPublishedVersionServeChat,
		openPublishedAgentChat,
	};
}
