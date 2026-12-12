import { computed, shallowRef, watch, type ComponentPublicInstance } from 'vue';
import { useElementVisibility } from '@vueuse/core';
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
	 * Tracks the exposure when the balance is low while the Gateway credits row
	 * is on screen. A row in a closed menu or below a scrolled list does not count.
	 * Call it from the setup of a view that lists the settings items, and pass
	 * the returned callback as the template ref of each item component.
	 */
	function trackExposureWhenLow() {
		const badgeRow = shallowRef<ComponentPublicInstance | null>(null);
		const isVisible = useElementVisibility(badgeRow);

		watch(
			[level, isVisible],
			([value, visible]) => {
				if (visible && (value === 'low' || value === 'empty')) {
					experimentStore.trackExposure('settings_badge');
				}
			},
			{ immediate: true },
		);

		return function setItemRef(itemId: string, el: Element | ComponentPublicInstance | null) {
			if (itemId !== GATEWAY_CREDITS_SETTINGS_ITEM_ID) return;
			badgeRow.value = el instanceof Element ? null : el;
		};
	}

	return { variant, trackExposureWhenLow };
}
