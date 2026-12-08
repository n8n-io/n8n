import { computed, watch } from 'vue';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayCreditsTopUpNudgesStore } from '@/experiments/gatewayCreditsTopUpNudges/stores/gatewayCreditsTopUpNudges.store';
import { getBalanceLevel } from '@/experiments/gatewayCreditsTopUpNudges/utils/balance';

export type BalanceBadgeVariant = 'success' | 'warning' | 'danger';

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
	 * Tracks the exposure when the balance is or becomes low. Call it from the
	 * setup of a view that shows the badge, so that a hidden badge does not count.
	 */
	function trackExposureWhenLow() {
		watch(
			level,
			(value) => {
				if (value === 'low' || value === 'empty') {
					experimentStore.trackExposure('settings_badge');
				}
			},
			{ immediate: true },
		);
	}

	return { variant, trackExposureWhenLow };
}
