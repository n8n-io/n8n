import { computed, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useAiGatewayStore } from '@/app/stores/aiGateway.store';
import { useGatewayActionChips } from './useGatewayActionChips';

/**
 * The Gateway credits actions for the @ menu. They load when the menu first
 * opens, show only while Gateway credits can pay for them (as the offer does),
 * and leave out the actions that are already in the input.
 */
export function useMentionGatewayActions(options: {
	menuOpen: MaybeRefOrGetter<boolean>;
	attachedSlugs: MaybeRefOrGetter<readonly string[]>;
}) {
	const settingsStore = useSettingsStore();
	const aiGatewayStore = useAiGatewayStore();
	const { actions, load } = useGatewayActionChips();

	watch(
		() => toValue(options.menuOpen),
		(open) => {
			if (!open || !settingsStore.isAiGatewayEnabled) return;
			void load();
			void aiGatewayStore.fetchWallet();
		},
		{ immediate: true },
	);

	return computed(() => {
		const balance = aiGatewayStore.balance;
		if (!settingsStore.isAiGatewayEnabled || balance === undefined || balance <= 0) return [];
		const attached = new Set(toValue(options.attachedSlugs));
		return actions.value.filter((action) => !attached.has(action.slug));
	});
}
