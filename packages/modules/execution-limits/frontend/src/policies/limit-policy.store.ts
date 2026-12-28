import type { ExecutionLimitPolicyDto, ExecutionLimitPolicyListDto } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { readonly, ref } from 'vue';
import { getLimitPolicies } from './limit-policy.api';

export const useLimitPolicyStore = defineStore('executionLimitsLimitPolicy', () => {
	const rootStore = useRootStore();

	const policies = ref<ExecutionLimitPolicyDto[] | null>(null);
	const nextCursor = ref<ExecutionLimitPolicyListDto['nextCursor']>(null);

	// Each first-page fetch starts a new generation. A page from an older generation
	// belongs to a list that the refresh replaced, so the store drops it.
	let generation = 0;
	let isRefreshing = false;

	async function fetchPolicies(): Promise<void> {
		const current = ++generation;
		isRefreshing = true;
		try {
			const page = await getLimitPolicies(rootStore.restApiContext);
			if (current !== generation) return;
			policies.value = page.data;
			nextCursor.value = page.nextCursor;
		} finally {
			if (current === generation) isRefreshing = false;
		}
	}

	async function fetchMorePolicies(): Promise<void> {
		if (isRefreshing || nextCursor.value === null) return;
		const current = generation;
		const page = await getLimitPolicies(rootStore.restApiContext, { cursor: nextCursor.value });
		if (current !== generation) return;
		const loadedIds = new Set(policies.value?.map(({ id }) => id));
		policies.value = [
			...(policies.value ?? []),
			...page.data.filter(({ id }) => !loadedIds.has(id)),
		];
		nextCursor.value = page.nextCursor;
	}

	return {
		policies: readonly(policies),
		nextCursor: readonly(nextCursor),
		fetchPolicies,
		fetchMorePolicies,
	};
});
