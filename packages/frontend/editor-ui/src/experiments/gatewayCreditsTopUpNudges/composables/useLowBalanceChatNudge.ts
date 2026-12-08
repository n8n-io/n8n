import { computed } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getWorkflow } from '@/app/api/workflows';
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
	 * not know: the nodes of the workflow then decide.
	 */
	usesGatewayCredits?: boolean;
	/** The workflow behind the chat. Needed for the runs-left estimate. */
	workflowId?: string;
};

/**
 * Shows a low-balance card in a chat after a reply. The card shows once per
 * chat and stays until the user dismisses it or opens another chat.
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
	const rootStore = useRootStore();
	const aiGatewayStore = useAiGatewayStore();
	const experimentStore = useGatewayCreditsTopUpNudgesStore();
	const { fetchRunCosts } = useWorkflowRunCosts();

	const nudge = computed(() => experimentStore.chatNudges[placement]);

	async function workflowUsesGatewayCredits(workflowId: string) {
		try {
			const workflow = await getWorkflow(rootStore.restApiContext, workflowId);
			return workflow.nodes.some((node) => aiGatewayStore.hasGatewayManagedCredential(node));
		} catch {
			return false;
		}
	}

	/** Call when a reply ends. Set `refreshWallet` to false when the caller already did. */
	async function checkAfterReply(reply: ChatReply, { refreshWallet = true } = {}) {
		if (!settingsStore.isAiGatewayEnabled || reply.usesGatewayCredits === false) return;

		if (refreshWallet) await aiGatewayStore.fetchWallet({ force: true });
		const { balance } = aiGatewayStore;
		const level = getBalanceLevel(balance);
		if (balance === undefined || level === undefined || level === 'ok') return;
		if (level === 'empty' && !includeEmpty) return;

		if (reply.usesGatewayCredits === undefined) {
			if (!reply.workflowId || !(await workflowUsesGatewayCredits(reply.workflowId))) return;
		}

		// Not every Gateway backend returns usage. Without it the card shows the balance.
		const averageRunCost = reply.workflowId
			? (await fetchRunCosts({ workflowId: reply.workflowId })).averageRunCost
			: undefined;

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
