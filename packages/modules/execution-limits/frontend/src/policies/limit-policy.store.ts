import type { ExecutionLimitPolicyDto, ExecutionLimitPolicyListDto } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { readonly, ref } from 'vue';
import { getLimitPolicies } from './limit-policy.api';

export const useLimitPolicyStore = defineStore('executionLimitsLimitPolicy', () => {
	const rootStore = useRootStore();

	const policies = ref<ExecutionLimitPolicyDto[] | null>(null);
	const nextCursor = ref<ExecutionLimitPolicyListDto['nextCursor']>(null);

	async function fetchPolicies(): Promise<void> {
		const page = await getLimitPolicies(rootStore.restApiContext);
		policies.value = page.data;
		nextCursor.value = page.nextCursor;
	}

	async function fetchMorePolicies(): Promise<void> {
		if (nextCursor.value === null) return;
		const page = await getLimitPolicies(rootStore.restApiContext, { cursor: nextCursor.value });
		policies.value = [...(policies.value ?? []), ...page.data];
		nextCursor.value = page.nextCursor;
	}

	return {
		policies: readonly(policies),
		nextCursor: readonly(nextCursor),
		fetchPolicies,
		fetchMorePolicies,
	};
});
