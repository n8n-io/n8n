import type {
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyListDto,
	UpdateExecutionLimitPolicyDto,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { readonly, ref } from 'vue';
import {
	createLimitPolicy,
	deleteLimitPolicy,
	duplicateLimitPolicy,
	getLimitPolicies,
	getLimitPolicy,
	updateLimitPolicy,
} from './limit-policy.api';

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

	async function createPolicy(
		body: CreateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		const policy = await createLimitPolicy(rootStore.restApiContext, body);
		addToList(policy);
		return policy;
	}

	async function duplicatePolicy(
		policyId: string,
		body: DuplicateExecutionLimitPolicyDto,
	): Promise<ExecutionLimitPolicyDto> {
		const policy = await duplicateLimitPolicy(rootStore.restApiContext, policyId, body);
		addToList(policy);
		return policy;
	}

	async function deletePolicy(policyId: string): Promise<void> {
		await deleteLimitPolicy(rootStore.restApiContext, policyId);
		if (currentPolicy.value?.id === policyId) currentPolicy.value = null;
		policies.value = policies.value?.filter(({ id }) => id !== policyId) ?? null;
	}

	function addToList(policy: ExecutionLimitPolicyDto) {
		if (policies.value) policies.value = [...policies.value, policy];
	}

	return {
		policies: readonly(policies),
		nextCursor: readonly(nextCursor),
		currentPolicy: readonly(currentPolicy),
		fetchPolicies,
		fetchMorePolicies,
		fetchPolicy,
		updatePolicy,
		createPolicy,
		duplicatePolicy,
		deletePolicy,
	};
});
