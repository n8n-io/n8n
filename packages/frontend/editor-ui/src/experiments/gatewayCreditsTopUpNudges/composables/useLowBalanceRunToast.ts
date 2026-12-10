import { h } from 'vue';
import { N8nLink } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import {
	isDroppedNotification,
	useToast,
	type NotificationHandle,
} from '@n8n/composables/useToast';
import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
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
	 * the Gateway usage has them.
	 */
	async function showIfLowBalance(run: { executionId: string; workflowId: string }) {
		const { balance } = aiGatewayStore;
		if (balance === undefined || getBalanceLevel(balance) === 'ok') {
			return false;
		}

		experimentStore.trackExposure('canvas_run_toast');
		if (!experimentStore.shouldShowNudges) {
			return false;
		}

		const { runCost, averageRunCost } = await fetchRunCosts(run);

		closeToast();
		const handle = toast.showMessage({
			type: 'warning',
			duration: 0,
			title: i18n.baseText('aiGateway.lowBalanceToast.title'),
			message: h('div', [
				h('p', getMessage(balance, runCost, averageRunCost)),
				h(
					N8nLink,
					{
						theme: 'text',
						underline: true,
						// An href makes the link reachable with the keyboard.
						href: '#',
						'data-test-id': 'ai-gateway-low-balance-toast-top-up',
						'data-attr': 'ai-gateway-low-balance-toast-top-up',
						onClick: (event: MouseEvent) => {
							event.preventDefault();
							closeToast();
							void openTopUp({ source: 'canvas_run_toast' });
						},
					},
					() => i18n.baseText('aiGateway.topUpNudge.topUp'),
				),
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
