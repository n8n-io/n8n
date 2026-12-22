import { computed } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useRootStore } from '@n8n/stores/useRootStore';
import { getWorkflow } from '@/app/api/workflows';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useRunsOnGatewayCredits } from '@/experiments/gatewayCreditsTopUpNudges/composables/useRunsOnGatewayCredits';
import { useWorkflowRunCosts } from '@/experiments/gatewayCreditsTopUpNudges/composables/useWorkflowRunCosts';
import {
	useGatewayCreditsTopUpNudgesStore,
	type ChatNudge,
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
		/** The open chat. `nudge` only returns the card of this chat. */
		currentChatKey?: () => string | undefined;
	} = {},
) {
	const { includeEmpty = true, currentChatKey } = options;
	const settingsStore = useSettingsStore();
	const rootStore = useRootStore();
	const aiGatewayStore = useAiGatewayStore();
	const experimentStore = useGatewayCreditsTopUpNudgesStore();
	const { fetchRunCosts } = useWorkflowRunCosts();
	const { runsOnGatewayCredits } = useRunsOnGatewayCredits();

	const nudge = computed<ChatNudge | undefined>(() => {
		const stored = experimentStore.chatNudges[placement];
		if (!stored || (currentChatKey && stored.chatKey !== currentChatKey())) return undefined;
		return { level: stored.level, balance: stored.balance, runsLeft: stored.runsLeft };
	});

	// One read per workflow is enough while the chat is open.
	const usesCreditsByWorkflow = new Map<string, boolean>();

	async function workflowUsesGatewayCredits(workflowId: string) {
		const known = usesCreditsByWorkflow.get(workflowId);
		if (known !== undefined) return known;
		try {
			const workflow = await getWorkflow(rootStore.restApiContext, workflowId);
			const usesCredits = runsOnGatewayCredits(workflow.nodes);
			usesCreditsByWorkflow.set(workflowId, usesCredits);
			return usesCredits;
		} catch {
			return false;
		}
	}

	/**
	 * Call when a reply ends. Set `refreshWallet` to false when the caller already did.
	 * Returns true when the card shows.
	 */
	async function checkAfterReply(
		reply: ChatReply,
		{ refreshWallet = true } = {},
	): Promise<boolean> {
		if (!settingsStore.isAiGatewayEnabled || !experimentStore.isInExperiment) return false;
		if (reply.usesGatewayCredits === false) return false;
		if (experimentStore.isChatNudgeClaimed(placement, reply.chatKey)) return false;

		// The workflow check comes first, so a chat that spends no credits reads no wallet.
		if (reply.usesGatewayCredits === undefined) {
			if (!reply.workflowId || !(await workflowUsesGatewayCredits(reply.workflowId))) {
				return false;
			}
		}

		if (refreshWallet) await aiGatewayStore.fetchWallet({ force: true });
		const { balance } = aiGatewayStore;
		const level = getBalanceLevel(balance);
		if (balance === undefined || level === undefined || level === 'ok') return false;
		if (level === 'empty' && !includeEmpty) return false;

		if (!experimentStore.claimChatNudge(placement, reply.chatKey)) return false;
		experimentStore.trackExposure(placement);
		if (!experimentStore.shouldShowNudges) return false;

		// Not every Gateway backend returns usage. Without it the card shows the balance.
		const averageRunCost =
			reply.workflowId && level === 'low'
				? (await fetchRunCosts({ workflowId: reply.workflowId })).averageRunCost
				: undefined;
		// The user can open another chat during the reads. Keep that chat's nudge.
		if (currentChatKey && currentChatKey() !== reply.chatKey) return false;

		experimentStore.setChatNudge(placement, {
			chatKey: reply.chatKey,
			level,
			balance,
			runsLeft: estimateRunsLeft(balance, averageRunCost),
		});
		return true;
	}

	function dismiss() {
		experimentStore.setChatNudge(placement, undefined);
	}

	return { nudge, checkAfterReply, dismiss };
}
