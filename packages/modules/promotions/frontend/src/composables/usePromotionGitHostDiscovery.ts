import type { PromotionRepository } from '@n8n/api-types';
import { getDebounceTime } from '@n8n/composables/useDebounce';
import { DEBOUNCE_TIME } from '@n8n/frontend-constants/durations';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useDebounceFn } from '@vueuse/core';
import { onScopeDispose, ref, watch } from 'vue';

import { fetchPromotionBranches, fetchPromotionRepositories } from '../promotionsSettings.api';

/** Matches the `search` length limit on the promotion discovery API query DTOs. */
export const MAX_PROMOTION_DISCOVERY_SEARCH_LENGTH = 255;

type DiscoveryContext = {
	providerId: string;
	kind: 'repository' | 'branch';
	repositoryId?: string;
	revision?: number;
};

type DiscoveryOption = { value: string; label: string; repository?: PromotionRepository };

/** Loads one searchable list. */
export function usePromotionGitHostDiscovery(context: DiscoveryContext) {
	const rootStore = useRootStore();
	const i18n = useI18n();
	const options = ref<DiscoveryOption[]>([]);
	const search = ref('');
	const loading = ref(false);
	const error = ref<string>();
	const validationError = ref<string>();
	let generation = 0;
	let loadedSearch: string | undefined;

	async function load(requestGeneration: number) {
		const repositoryId = context.repositoryId;
		if (
			requestGeneration !== generation ||
			(context.kind === 'branch' &&
				(!repositoryId || search.value.length > MAX_PROMOTION_DISCOVERY_SEARCH_LENGTH))
		)
			return;
		loading.value = true;
		error.value = undefined;
		try {
			const query = { search: search.value || undefined, limit: 25 };
			let pageOptions: DiscoveryOption[];
			if (context.kind === 'repository') {
				const page = await fetchPromotionRepositories(
					rootStore.publicApiContext,
					context.providerId,
					query,
				);
				pageOptions = page.data.map((repository) => ({
					value: repository.remoteUrl,
					label: repository.fullPath,
					repository,
				}));
			} else if (repositoryId) {
				const page = await fetchPromotionBranches(
					rootStore.publicApiContext,
					context.providerId,
					repositoryId,
					query,
				);
				pageOptions = page.data.map((branch) => ({ value: branch.name, label: branch.name }));
			} else return;
			if (requestGeneration !== generation) return;
			options.value = pageOptions;
			loadedSearch = query.search ?? '';
		} catch (cause) {
			if (requestGeneration !== generation) return;
			options.value = [];
			loadedSearch = undefined;
			error.value =
				context.kind === 'branch'
					? i18n.baseText('settings.promotions.discovery.branch.error')
					: cause instanceof Error
						? cause.message
						: i18n.baseText('settings.promotions.discovery.error');
		} finally {
			if (requestGeneration === generation) loading.value = false;
		}
	}

	const debouncedLoad = useDebounceFn(load, getDebounceTime(DEBOUNCE_TIME.INPUT.SEARCH));
	function onSearch(value: string) {
		if (context.kind === 'branch' && !context.repositoryId) return;
		const query = value.trim();
		if (query === search.value) return;
		search.value = query;
		error.value = undefined;
		if (context.kind === 'branch' && query.length > MAX_PROMOTION_DISCOVERY_SEARCH_LENGTH) {
			generation++;
			loading.value = false;
			validationError.value = i18n.baseText('settings.promotions.discovery.searchTooLong', {
				interpolate: { max: String(MAX_PROMOTION_DISCOVERY_SEARCH_LENGTH) },
			});
			return;
		}
		validationError.value = undefined;
		// Keep the current options until the new ones arrive, so the list does not collapse.
		loading.value = true;
		void debouncedLoad(++generation);
	}

	function cancel() {
		generation++;
		loading.value = false;
		error.value = undefined;
		validationError.value = undefined;
	}

	function resetSearch() {
		if (!search.value && !validationError.value) return;
		cancel();
		search.value = '';
		if (loadedSearch !== '') {
			void load(generation);
		}
	}

	watch(
		() => [context.providerId, context.repositoryId, context.kind, context.revision],
		() => {
			cancel();
			search.value = '';
			options.value = [];
			loadedSearch = undefined;
			void load(generation);
		},
		{ immediate: true },
	);

	onScopeDispose(() => {
		generation++;
	});

	return {
		options,
		search,
		loading,
		error,
		validationError,
		onSearch,
		resetSearch,
		cancel,
		retry: async () => await load(generation),
	};
}
