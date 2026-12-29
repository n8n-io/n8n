import type {
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyListDto,
	UpdateExecutionLimitPolicyDto,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { readonly, ref } from 'vue';
import { getLimitPolicies, getLimitPolicy, updateLimitPolicy } from './limit-policy.api';

export const useLimitPolicyStore = defineStore('executionLimitsLimitPolicy', () => {
	const rootStore = useRootStore();

	const policies = ref<ExecutionLimitPolicyDto[] | null>(null);
	const nextCursor = ref<ExecutionLimitPolicyListDto['nextCursor']>(null);
	const currentPolicy = ref<ExecutionLimitPolicyDto | null>(null);

	// Each first-page fetch starts a new generation. A page from an older generation
	// belongs to a list that the refresh replaced, so the store drops it.
	let generation = 0;
	let isRefreshing = false;
	let requestedPolicyId: string | null = null;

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

	async function fetchPolicy(policyId: string): Promise<void> {
		requestedPolicyId = policyId;
		currentPolicy.value = null;
		const policy = await getLimitPolicy(rootStore.restApiContext, policyId);
		if (requestedPolicyId !== policyId) return;
		currentPolicy.value = policy;
	}

	async function updatePolicy(
		policyId: string,
		body: UpdateExecutionLimitPolicyDto,
	): Promise<void> {
		const policy = await updateLimitPolicy(rootStore.restApiContext, policyId, body);
		if (requestedPolicyId === policyId) currentPolicy.value = policy;
		policies.value = policies.value?.map((item) => (item.id === policy.id ? policy : item)) ?? null;
	}

	return {
		policies: readonly(policies),
		nextCursor: readonly(nextCursor),
		currentPolicy: readonly(currentPolicy),
		fetchPolicies,
		fetchMorePolicies,
		fetchPolicy,
		updatePolicy,
	};
});
