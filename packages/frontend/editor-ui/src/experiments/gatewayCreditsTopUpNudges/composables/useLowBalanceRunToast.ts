import { h } from 'vue';
import { useI18n } from '@n8n/i18n';
import {
	isDroppedNotification,
	useToast,
	type NotificationHandle,
} from '@n8n/composables/useToast';
import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import TopUpButton from '@/experiments/gatewayCreditsTopUpNudges/components/TopUpButton.vue';
import { useWorkflowRunCosts } from '@/experiments/gatewayCreditsTopUpNudges/composables/useWorkflowRunCosts';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { formatUsd, getBalanceLevel } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';
import { estimateRunsLeft } from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

// Module-level so that consecutive runs replace the toast instead of stacking it.
let activeToast: NotificationHandle | null = null;

export function useLowBalanceRunToast() {
	const aiGatewayStore = useAiGatewayStore();
	const experimentStore = useGatewayCreditsTopUpNudgesStore();
	const { fetchRunCosts } = useWorkflowRunCosts();
	const toast = useToast();
	const i18n = useI18n();
	const { openTopUp } = useAiGatewayTopUp();

	function closeToast() {
		activeToast?.close();
		activeToast = null;
	}

	function getMessage(balance: number, runCost?: number, averageRunCost?: number): string {
		const runsLeft = estimateRunsLeft(balance, averageRunCost);
		const interpolate = {
			balance: formatUsd(balance),
			cost: runCost === undefined ? '' : formatUsd(runCost),
			count: String(runsLeft),
		};

		if (runCost !== undefined && runsLeft > 0) {
			return i18n.baseText('aiGateway.lowBalanceToast.message.withRunCostAndRunsLeft', {
				adjustToNumber: runsLeft,
				interpolate,
			});
		}
		if (runCost !== undefined) {
			return i18n.baseText('aiGateway.lowBalanceToast.message.withRunCost', { interpolate });
		}
		if (runsLeft > 0) {
			return i18n.baseText('aiGateway.lowBalanceToast.message.withRunsLeft', {
				adjustToNumber: runsLeft,
				interpolate,
			});
		}
		return i18n.baseText('aiGateway.lowBalanceToast.message', { interpolate });
	}

	/**
	 * Shows the top-up toast after a run when the wallet balance is below the
	 * threshold. Adds the cost of the run and an estimate of the runs left when
	 * the Gateway usage has them. Set `emptyOnly` after a failed run: a low balance
	 * did not cause the failure, but an empty one can.
	 */
	async function showIfLowBalance(
		run: { executionId: string; workflowId: string },
		{ emptyOnly = false } = {},
	) {
		const { balance } = aiGatewayStore;
		const level = getBalanceLevel(balance);
		if (balance === undefined || level === undefined || level === 'ok') {
			// A top-up since the last run makes its warning out of date.
			closeToast();
			return false;
		}
		if (emptyOnly && level !== 'empty') return false;

		experimentStore.trackExposure('canvas_run_toast');
		if (!experimentStore.shouldShowNudges) {
			return false;
		}

		const { runCost, averageRunCost } = await fetchRunCosts(run);
		// A wallet refresh during the usage request can make this warning out of date.
		const latestLevel = getBalanceLevel(aiGatewayStore.balance);
		if (latestLevel !== level) {
			// A top-up also makes the warning of an earlier run out of date.
			if (latestLevel === 'ok') closeToast();
			return false;
		}

		closeToast();
		const handle = toast.showMessage({
			type: 'warning',
			duration: 0,
			title: i18n.baseText(
				level === 'empty'
					? 'aiGateway.lowBalanceToast.title.empty'
					: 'aiGateway.lowBalanceToast.title',
			),
			message: h('div', [
				h('p', getMessage(balance, runCost, averageRunCost)),
				h(TopUpButton, {
					size: 'medium',
					'data-test-id': 'ai-gateway-low-balance-toast-top-up',
					'data-attr': 'ai-gateway-low-balance-toast-top-up',
					onClick: () => {
						closeToast();
						void openTopUp({ source: 'canvas_run_toast' });
					},
				}),
			]),
			onClose: () => {
				if (activeToast === handle) activeToast = null;
			},
		});
		if (isDroppedNotification(handle)) return false;
		activeToast = handle;

		return true;
	}

	return { showIfLowBalance };
}
