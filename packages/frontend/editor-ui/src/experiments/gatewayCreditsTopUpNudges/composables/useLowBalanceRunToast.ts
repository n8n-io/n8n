import { h } from 'vue';
import { N8nLink } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast, type NotificationHandle } from '@n8n/composables/useToast';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { getGatewayUsage } from '@/features/ai/assistant/assistant.api';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { summarizeRunCosts } from '@/experiments/gatewayCreditsTopUpNudges/utils/runCosts';

/**
 * Balance in USD below which a run shows the top-up toast. A fixed amount, so the
 * toast does not need the usage history to decide.
 */
export const LOW_BALANCE_THRESHOLD = 0.5;

// Enough recent usage to average the last few runs of an active workflow.
const USAGE_SAMPLE_SIZE = 100;

// Module-level so that consecutive runs replace the toast instead of stacking it.
let activeToast: NotificationHandle | null = null;

function formatUsd(amount: number): string {
	// A cheap run costs a fraction of a cent, which two decimals would show as $0.00.
	const decimals = amount > 0 && amount < 0.01 ? 3 : 2;
	return `$${amount.toFixed(decimals)}`;
}

export function useLowBalanceRunToast() {
	const aiGatewayStore = useAiGatewayStore();
	const experimentStore = useGatewayCreditsTopUpNudgesStore();
	const rootStore = useRootStore();
	const toast = useToast();
	const i18n = useI18n();
	const { openTopUp } = useAiGatewayTopUp();

	function closeToast() {
		activeToast?.close();
		activeToast = null;
	}

	async function getRunCosts(run: { executionId: string; workflowId: string }) {
		try {
			const usage = await getGatewayUsage(rootStore.restApiContext, 0, USAGE_SAMPLE_SIZE);
			return summarizeRunCosts(usage.entries, run);
		} catch {
			// The toast still works without costs, so a failed request only drops them.
			return {};
		}
	}

	function getMessage(balance: number, runCost?: number, averageRunCost?: number): string {
		const runsLeft = averageRunCost ? Math.floor(balance / averageRunCost) : 0;
		const interpolate = {
			balance: formatUsd(Math.max(balance, 0)),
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
		if (balance === undefined || balance >= LOW_BALANCE_THRESHOLD) {
			return false;
		}

		experimentStore.trackExposure('canvas_run_toast');
		if (!experimentStore.shouldShowNudges) {
			return false;
		}

		const { runCost, averageRunCost } = await getRunCosts(run);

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
						'data-test-id': 'ai-gateway-low-balance-toast-top-up',
						'data-attr': 'ai-gateway-low-balance-toast-top-up',
						onClick: () => {
							closeToast();
							void openTopUp({ source: 'canvas_run_toast' });
						},
					},
					() => i18n.baseText('aiGateway.lowBalanceToast.topUp'),
				),
			]),
			onClose: () => {
				if (activeToast === handle) activeToast = null;
			},
		});
		activeToast = handle;

		return true;
	}

	return { showIfLowBalance };
}
