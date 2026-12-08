import { h } from 'vue';
import { N8nLink } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useToast, type NotificationHandle } from '@n8n/composables/useToast';
import { useAiGatewayTopUp } from '@/app/composables/useAiGatewayTopUp';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';

/**
 * Balance in USD below which a run shows the top-up toast. A fixed amount until
 * we can estimate the cost of a run.
 */
export const AI_GATEWAY_LOW_BALANCE_THRESHOLD = 0.5;

// Module-level so that consecutive runs replace the toast instead of stacking it.
let activeToast: NotificationHandle | null = null;

export function useAiGatewayLowBalanceToast() {
	const aiGatewayStore = useAiGatewayStore();
	const toast = useToast();
	const i18n = useI18n();
	const { openTopUp } = useAiGatewayTopUp();

	function closeToast() {
		activeToast?.close();
		activeToast = null;
	}

	/** Shows the top-up toast when the wallet balance is below the threshold. */
	function showIfLowBalance(): boolean {
		const { balance } = aiGatewayStore;
		if (balance === undefined || balance >= AI_GATEWAY_LOW_BALANCE_THRESHOLD) {
			return false;
		}

		closeToast();

		const handle = toast.showMessage({
			type: 'warning',
			duration: 0,
			title: i18n.baseText('aiGateway.lowBalanceToast.title'),
			message: h('div', [
				h(
					'p',
					i18n.baseText('aiGateway.lowBalanceToast.message', {
						interpolate: { balance: `$${Math.max(balance, 0).toFixed(2)}` },
					}),
				),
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
