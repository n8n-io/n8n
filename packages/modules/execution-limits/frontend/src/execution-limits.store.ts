import type {
	CreateExecutionLimitPolicyDto,
	DuplicateExecutionLimitPolicyDto,
	ExecutionLimitPolicyAssignableScope,
	ExecutionLimitPolicyDto,
	ExecutionLimitPolicyPageQueryDto,
	InstanceExecutionLimitDto,
	PutExecutionLimitScopePolicyDto,
	PutInstanceExecutionLimitDto,
	PutProjectExecutionLimitDto,
	UpdateExecutionLimitPolicyDto,
} from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import * as api from './execution-limits.api';
import { EXECUTION_LIMITS_STORE_ID } from './execution-limits.constants';

export const useExecutionLimitsStore = defineStore(EXECUTION_LIMITS_STORE_ID, () => {
	const rootStore = useRootStore();
	const instanceLimit = ref<InstanceExecutionLimitDto | null>(null);
	const policies = ref<ExecutionLimitPolicyDto[]>([]);
	const policiesNextCursor = ref<string | null>(null);

	async function fetchInstanceLimit() {
		instanceLimit.value = await api.getInstanceExecutionLimit(rootStore.restApiContext);
		return instanceLimit.value;
	}

	async function updateInstanceLimit(payload: PutInstanceExecutionLimitDto) {
		instanceLimit.value = await api.putInstanceExecutionLimit(rootStore.restApiContext, payload);
		return instanceLimit.value;
	}

	async function fetchPolicies(query?: Partial<ExecutionLimitPolicyPageQueryDto>) {
		const result = await api.listExecutionLimitPolicies(rootStore.restApiContext, query);
		if (query?.cursor) {
			policies.value.push(...result.data);
		} else {
			policies.value = result.data;
		}
		policiesNextCursor.value = result.nextCursor;
		return result;
	}

	function replaceListedPolicy(policy: ExecutionLimitPolicyDto) {
		const index = policies.value.findIndex(({ id }) => id === policy.id);
		if (index !== -1) policies.value[index] = policy;
	}

	async function fetchPolicy(policyId: string) {
		const policy = await api.getExecutionLimitPolicy(rootStore.restApiContext, policyId);
		replaceListedPolicy(policy);
		return policy;
	}

	async function createPolicy(payload: CreateExecutionLimitPolicyDto) {
		const policy = await api.createExecutionLimitPolicy(rootStore.restApiContext, payload);
		policies.value.push(policy);
		return policy;
	}

	async function updatePolicy(policyId: string, payload: UpdateExecutionLimitPolicyDto) {
		const policy = await api.updateExecutionLimitPolicy(
			rootStore.restApiContext,
			policyId,
			payload,
		);
		replaceListedPolicy(policy);
		return policy;
	}

	async function deletePolicy(policyId: string) {
		await api.deleteExecutionLimitPolicy(rootStore.restApiContext, policyId);
		policies.value = policies.value.filter(({ id }) => id !== policyId);
	}

	async function duplicatePolicy(policyId: string, payload: DuplicateExecutionLimitPolicyDto) {
		const policy = await api.duplicateExecutionLimitPolicy(
			rootStore.restApiContext,
			policyId,
			payload,
		);
		policies.value.push(policy);
		return policy;
	}

	async function fetchPolicyProjects(
		policyId: string,
		query?: Partial<ExecutionLimitPolicyPageQueryDto>,
	) {
		return await api.listExecutionLimitPolicyProjects(rootStore.restApiContext, policyId, query);
	}

	async function assignPolicyProjects(policyId: string, projectIds: string[]) {
		return await api.assignExecutionLimitPolicyProjects(rootStore.restApiContext, policyId, {
			projectIds,
		});
	}

	async function unassignPolicyProjects(policyId: string, projectIds: string[]) {
		return await api.unassignExecutionLimitPolicyProjects(
			rootStore.restApiContext,
			policyId,
			projectIds,
		);
	}

	async function fetchProjectLimit(projectId: string) {
		return await api.getProjectExecutionLimit(rootStore.restApiContext, projectId);
	}

	async function updateProjectLimit(projectId: string, payload: PutProjectExecutionLimitDto) {
		return await api.putProjectExecutionLimit(rootStore.restApiContext, projectId, payload);
	}

	async function deleteProjectLimit(projectId: string) {
		return await api.deleteProjectExecutionLimit(rootStore.restApiContext, projectId);
	}

	async function fetchScopePolicy(scope: ExecutionLimitPolicyAssignableScope) {
		return await api.getExecutionLimitScopePolicy(rootStore.restApiContext, scope);
	}

	async function updateScopePolicy(
		scope: ExecutionLimitPolicyAssignableScope,
		payload: PutExecutionLimitScopePolicyDto,
	) {
		return await api.putExecutionLimitScopePolicy(rootStore.restApiContext, scope, payload);
	}

	return {
		instanceLimit,
		policies,
		policiesNextCursor,
		fetchInstanceLimit,
		updateInstanceLimit,
		fetchPolicies,
		fetchPolicy,
		createPolicy,
		updatePolicy,
		deletePolicy,
		duplicatePolicy,
		fetchPolicyProjects,
		assignPolicyProjects,
		unassignPolicyProjects,
		fetchProjectLimit,
		updateProjectLimit,
		deleteProjectLimit,
		fetchScopePolicy,
		updateScopePolicy,
	};
});
