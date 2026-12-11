import { toPromotionReviewPolicy, type PromotionReviewPolicy } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, onMounted, ref } from 'vue';

import { getPromotionSettings } from '../promotions.api';

/**
 * The instance review policy that the server applies on every promote. Undefined until the
 * settings load, and after a failed load, so the page never guesses.
 */
export function usePromotionReviewPolicy() {
	const rootStore = useRootStore();
	const policy = ref<PromotionReviewPolicy>();

	onMounted(async () => {
		try {
			policy.value = toPromotionReviewPolicy(
				await getPromotionSettings(rootStore.publicApiContext),
			);
		} catch {
			// The server applies the policy on every promote, so the page works without it.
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
