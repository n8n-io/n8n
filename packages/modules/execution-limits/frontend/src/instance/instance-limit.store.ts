import type { InstanceExecutionLimitDto, PutInstanceExecutionLimitDto } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { defineStore } from 'pinia';
import { readonly, ref } from 'vue';
import { getInstanceLimit, putInstanceLimit } from './instance-limit.api';

export const useInstanceLimitStore = defineStore('executionLimitsInstanceLimit', () => {
	const rootStore = useRootStore();

	const instanceLimit = ref<InstanceExecutionLimitDto | null>(null);

	async function fetchInstanceLimit(): Promise<void> {
		instanceLimit.value = await getInstanceLimit(rootStore.restApiContext);
	}

	async function updateInstanceLimit(body: PutInstanceExecutionLimitDto): Promise<void> {
		instanceLimit.value = await putInstanceLimit(rootStore.restApiContext, body);
	}

	return { instanceLimit: readonly(instanceLimit), fetchInstanceLimit, updateInstanceLimit };
});
