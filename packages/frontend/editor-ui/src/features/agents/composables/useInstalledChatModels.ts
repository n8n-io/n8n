import type { AgentChatModelNode } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, toValue, watch, watchEffect, type MaybeRefOrGetter } from 'vue';

import { useCredentialsStore } from '@/features/credentials/credentials.store';

import {
	CHAT_MODEL_NODE_PROVIDER,
	type InstalledChatModelGroup,
} from '@/features/agents/model-providers';
import { getChatModelNodes, getProviderModels } from './useAgentApi';

interface ModelList {
	models: InstalledChatModelGroup['models'];
	isLoading: boolean;
	unavailable: boolean;
}

/**
 * Chat model nodes from community packages and custom extensions, for the agent model picker.
 * The credential type selects the node, so each node lists the models of its selected credential.
 */
export function useInstalledChatModels(
	projectId: MaybeRefOrGetter<string>,
	boundCredentialId: MaybeRefOrGetter<string | null | undefined>,
) {
	const rootStore = useRootStore();
	const credentialsStore = useCredentialsStore();
	const nodes = ref<AgentChatModelNode[]>([]);
	const pickedCredentials = ref<Record<string, string>>({});
	const modelLists = ref<Record<string, ModelList>>({});

	watch(
		() => toValue(projectId),
		async (id) => {
			if (!id) return;
			const loaded = await getChatModelNodes(rootStore.restApiContext, id).catch(() => []);
			// The user can switch projects while the request runs.
			if (toValue(projectId) === id) nodes.value = loaded;
		},
		{ immediate: true },
	);

	function credentialsOf(node: AgentChatModelNode) {
		return node.credentialTypes
			.flatMap((type) => credentialsStore.getUsableCredentialByType(type))
			.toSorted((a, b) => a.name.localeCompare(b.name));
	}

	/** The saved credential wins, then the one the user picked, then the first one. */
	function credentialIdOf(node: AgentChatModelNode): string | null {
		const usableIds = credentialsOf(node).map(({ id }) => id);
		const candidates = [toValue(boundCredentialId), pickedCredentials.value[node.nodeType]];
		return candidates.find((id) => id && usableIds.includes(id)) ?? usableIds[0] ?? null;
	}

	async function loadModels(credentialId: string) {
		modelLists.value = {
			...modelLists.value,
			[credentialId]: { models: [], isLoading: true, unavailable: false },
		};
		try {
			const response = await getProviderModels(
				rootStore.restApiContext,
				toValue(projectId),
				CHAT_MODEL_NODE_PROVIDER,
				credentialId,
			);
			const models = response.models.map(({ id, name }) => ({ id, name }));
			modelLists.value = {
				...modelLists.value,
				[credentialId]: { models, isLoading: false, unavailable: response.unavailable === true },
			};
		} catch {
			modelLists.value = {
				...modelLists.value,
				[credentialId]: { models: [], isLoading: false, unavailable: true },
			};
		}
	}

	const groups = computed<InstalledChatModelGroup[]>(() =>
		nodes.value.map((node) => {
			const credentialId = credentialIdOf(node);
			const list = credentialId ? modelLists.value[credentialId] : undefined;
			return {
				...node,
				credentialId,
				models: list?.models ?? [],
				isLoading: list?.isLoading ?? credentialId !== null,
				unavailable: list?.unavailable ?? false,
			};
		}),
	);

	watchEffect(() => {
		for (const { credentialId } of groups.value) {
			if (credentialId && !(credentialId in modelLists.value)) void loadModels(credentialId);
		}
	});

	function selectCredential(nodeType: string, credentialId: string) {
		pickedCredentials.value = { ...pickedCredentials.value, [nodeType]: credentialId };
	}

	/** The group of a saved `community/<model>` config, found by the type of its credential. */
	function groupOfCredential(credentialId: string): InstalledChatModelGroup | undefined {
		const type = credentialsStore.getCredentialById(credentialId)?.type;
		return type ? groups.value.find((group) => group.credentialTypes.includes(type)) : undefined;
	}

	return { groups, selectCredential, groupOfCredential };
}
