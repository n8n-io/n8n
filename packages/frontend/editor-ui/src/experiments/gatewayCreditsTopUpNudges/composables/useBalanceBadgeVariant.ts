import { computed, watch } from 'vue';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { getBalanceLevel } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';

export type BalanceBadgeVariant = 'success' | 'warning' | 'danger';

/** The id of the Gateway credits settings item, which shows the badge. */
export const GATEWAY_CREDITS_SETTINGS_ITEM_ID = 'settings-n8n-connect';

/** Badge color of the Gateway credits balance: warning when low, danger when empty. */
export function useBalanceBadgeVariant() {
	const aiGatewayStore = useAiGatewayStore();
	const experimentStore = useGatewayCreditsTopUpNudgesStore();

	const level = computed(() => getBalanceLevel(aiGatewayStore.balance));

	const variant = computed<BalanceBadgeVariant>(() => {
		if (!experimentStore.shouldShowNudges) return 'success';
		if (level.value === 'empty') return 'danger';
		if (level.value === 'low') return 'warning';
		return 'success';
	});

	/**
	 * Tracks the exposure when the balance is low while the badge is visible.
	 * Call it from the setup of a view that can show the badge.
	 */
	function trackExposureWhenLow(isBadgeVisible: () => boolean) {
		watch(
			[level, isBadgeVisible],
			([value, visible]) => {
				if (visible && (value === 'low' || value === 'empty')) {
					experimentStore.trackExposure('settings_badge');
				}
			},
			{ immediate: true },
		);
	}

	return { variant, trackExposureWhenLow };
}
