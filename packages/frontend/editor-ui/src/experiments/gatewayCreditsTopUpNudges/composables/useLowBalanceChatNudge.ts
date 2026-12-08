import { computed } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useWorkflowRunCosts } from '@/experiments/gatewayCreditsTopUpNudges/composables/useWorkflowRunCosts';
import {
	useGatewayCreditsTopUpNudgesStore,
	type ChatNudgePlacement,
} from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { getBalanceLevel } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';
import { estimateRunsLeft } from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

export type ChatReply = {
	/** Identifies the chat. Each chat shows the card at most once per page load. */
	chatKey: string;
	/**
	 * Whether the reply ran on Gateway credits. Leave it out when the caller does
	 * not know: the Gateway usage of the workflow then decides.
	 */
	usesGatewayCredits?: boolean;
	/** The workflow behind the chat. Needed for the runs-left estimate. */
	workflowId?: string;
	executionId?: string;
};

/**
 * Shows a low-balance card at the end of a chat after a reply. The card shows
 * once per chat, and the next message hides it.
 */
export function useLowBalanceChatNudge(
	placement: ChatNudgePlacement,
	options: {
		/** False when the chat already explains an empty balance in its own way. */
		includeEmpty?: boolean;
	} = {},
) {
	const { includeEmpty = true } = options;
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const experimentStore = useGatewayCreditsTopUpNudgesStore();
	const { fetchRunCosts } = useWorkflowRunCosts();

	const nudge = computed(() => experimentStore.chatNudges[placement]);

	/** Call when a reply ends. Set `refreshWallet` to false when the caller already did. */
	async function checkAfterReply(reply: ChatReply, { refreshWallet = true } = {}) {
		if (!settingsStore.isAiGatewayEnabled || reply.usesGatewayCredits === false) return;

		if (refreshWallet) await aiGatewayStore.fetchWallet({ force: true });
		const { balance } = aiGatewayStore;
		const level = getBalanceLevel(balance);
		if (balance === undefined || level === undefined || level === 'ok') return;
		if (level === 'empty' && !includeEmpty) return;

		let averageRunCost: number | undefined;
		if (reply.workflowId) {
			const costs = await fetchRunCosts({
				workflowId: reply.workflowId,
				executionId: reply.executionId,
			});
			averageRunCost = costs.averageRunCost;
			const hasUsage = costs.runCost !== undefined || costs.averageRunCost !== undefined;
			if (reply.usesGatewayCredits === undefined && !hasUsage) return;
		} else if (reply.usesGatewayCredits === undefined) {
			return;
		}

		if (!experimentStore.claimChatNudge(placement, reply.chatKey)) return;
		experimentStore.trackExposure(placement);
		if (!experimentStore.shouldShowNudges) return;

		experimentStore.setChatNudge(placement, {
			level,
			balance,
			runsLeft: estimateRunsLeft(balance, averageRunCost),
		});
	}

	function dismiss() {
		experimentStore.setChatNudge(placement, undefined);
	}

	return { nudge, checkAfterReply, dismiss };
}
