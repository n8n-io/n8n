import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, ref } from 'vue';

import { getPromotionSettings } from '../promotions.api';

type PromotionReviewPolicy = 'off' | 'perEnvironment' | 'alwaysRequired';

/**
 * The instance review policy that the server applies on every promote: reviews off, each
 * environment decides, or every promote pushes a new branch. Undefined until the settings
 * load, and after a failed load, so the page never guesses.
 */
export function usePromotionRequireApproval() {
	const rootStore = useRootStore();
	const policy = ref<PromotionReviewPolicy>();

	onMounted(async () => {
		try {
			const settings = await getPromotionSettings(rootStore.publicApiContext);
			if (!settings.reviewsEnabled) policy.value = 'off';
			else if (settings.requireApproval === 'alwaysRequired') policy.value = 'alwaysRequired';
			else policy.value = 'perEnvironment';
		} catch {
			// The server applies the setting on every promote, so the page works without it.
		}
	});

	const isAlwaysRequired = computed(() =>
		policy.value === undefined ? undefined : policy.value === 'alwaysRequired',
	);
	const isReviewsOff = computed(() =>
		policy.value === undefined ? undefined : policy.value === 'off',
	);

	return { isAlwaysRequired, isReviewsOff };
}
