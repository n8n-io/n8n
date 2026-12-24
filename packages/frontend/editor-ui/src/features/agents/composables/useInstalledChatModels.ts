import type { AgentChatModelNode } from '@n8n/api-types';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, ref, toValue, watch, watchEffect, type MaybeRefOrGetter } from 'vue';

import { useCredentialsStore } from '@/features/credentials/credentials.store';

import {
	CHAT_MODEL_NODE_PROVIDER,
	type InstalledChatModelGroup,
} from '@/features/agents/model-providers';
import { getChatModelNodes, getProviderModels } from './useAgentApi';

type ModelList = Pick<InstalledChatModelGroup, 'models' | 'isLoading' | 'unavailable'>;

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
	/** Keyed by node type. */
	const pickedCredentials = ref(new Map<string, string>());
	/** Keyed by credential id. */
	const modelLists = ref(new Map<string, ModelList>());

	watch(
		() => toValue(projectId),
		async (id) => {
			// Model lists and credentials belong to a project.
			modelLists.value = new Map();
			pickedCredentials.value = new Map();
			if (!id) return;
			const loaded = await getChatModelNodes(rootStore.restApiContext, id).catch(() => []);
			// The user can switch projects while the request runs.
			if (toValue(projectId) === id) nodes.value = loaded;
		},
		{ immediate: true },
	);

	// A pick belongs to the agent that is open. Another agent brings its own saved credential.
	watch(
		() => toValue(boundCredentialId),
		() => {
			pickedCredentials.value = new Map();
		},
	);

	/**
	 * Only the credentials that the agent can use. The store's unscoped list follows the newest
	 * fetch, which can be for another scope.
	 */
	function credentialsOf(node: AgentChatModelNode): InstalledChatModelGroup['credentials'] {
		const usable = credentialsStore.getUsableCredentialsForScope({
			projectId: toValue(projectId),
			forAgent: true,
		});
		return Object.values(usable ?? {})
			.filter(({ type }) => node.credentialTypes.includes(type))
			.map(({ id, name }) => ({ id, name }))
			.toSorted((a, b) => a.name.localeCompare(b.name));
	}

	/**
	 * The credential that the user picked wins, so its models show before the user saves it with
	 * a model. Then the saved credential, then the first one.
	 */
	function credentialIdOf(
		nodeType: string,
		credentials: InstalledChatModelGroup['credentials'],
	): string | null {
		const usableIds = credentials.map(({ id }) => id);
		const candidates = [pickedCredentials.value.get(nodeType), toValue(boundCredentialId)];
		return candidates.find((id) => id && usableIds.includes(id)) ?? usableIds[0] ?? null;
	}

	async function loadModels(credentialId: string) {
		const id = toValue(projectId);
		modelLists.value.set(credentialId, { models: [], isLoading: true, unavailable: false });
		try {
			const response = await getProviderModels(
				rootStore.restApiContext,
				id,
				CHAT_MODEL_NODE_PROVIDER,
				credentialId,
			);
			if (toValue(projectId) !== id) return;
			const models = response.models.map(({ id, name }) => ({ id, name }));
			modelLists.value.set(credentialId, {
				models,
				isLoading: false,
				unavailable: response.unavailable === true,
			});
		} catch {
			if (toValue(projectId) !== id) return;
			modelLists.value.set(credentialId, { models: [], isLoading: false, unavailable: true });
		}
	}

	const groups = computed<InstalledChatModelGroup[]>(() =>
		nodes.value.map((node) => {
			const credentials = credentialsOf(node);
			const credentialId = credentialIdOf(node.nodeType, credentials);
			const list = credentialId ? modelLists.value.get(credentialId) : undefined;
			return {
				...node,
				credentialId,
				credentials,
				models: list?.models ?? [],
				isLoading: list?.isLoading ?? credentialId !== null,
				unavailable: list?.unavailable ?? false,
			};
		}),
	);

	watchEffect(() => {
		for (const { credentialId } of groups.value) {
			if (credentialId && !modelLists.value.has(credentialId)) void loadModels(credentialId);
		}
	});

	function selectCredential(nodeType: string, credentialId: string) {
		pickedCredentials.value.set(nodeType, credentialId);
	}

	/** The group of a saved `community/<model>` config, found by the type of its credential. */
	function groupOfCredential(credentialId: string): InstalledChatModelGroup | undefined {
		const type = credentialsStore.getCredentialById(credentialId)?.type;
		return type ? groups.value.find((group) => group.credentialTypes.includes(type)) : undefined;
	}

	return { groups, selectCredential, groupOfCredential };
}
