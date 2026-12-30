import { createSharedComposable } from '@vueuse/core';
import { ref } from 'vue';
import { useRootStore } from '@n8n/stores/useRootStore';
import { fetchMcpRegistryCatalog } from '@/features/shared/toolsConnection/mcpRegistry.api';
import {
	toGatewayActionChips,
	type GatewayActionChip,
} from '@/features/ai/instanceAi/gatewayActionsOffer';

/**
 * The active Gateway credits actions, loaded on the first `load()`. A failed
 * load leaves the list empty and lets the next call try again: callers show
 * actions as an extra, never as an error.
 */
export const useGatewayActionChips = createSharedComposable(() => {
	const rootStore = useRootStore();
	const actions = ref<GatewayActionChip[]>([]);
	let request: Promise<void> | null = null;

	async function load(): Promise<void> {
		request ??= fetchMcpRegistryCatalog(rootStore.restApiContext)
			.then((servers) => {
				actions.value = toGatewayActionChips(servers);
			})
			.catch(() => {
				request = null;
			});
		await request;
	}

	return { actions, load };
});
