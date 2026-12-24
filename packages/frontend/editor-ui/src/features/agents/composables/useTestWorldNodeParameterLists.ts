import type { AgentTestWorldLookupResponse } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import type { INodePropertyOptions } from 'n8n-workflow';
import {
	computed,
	onScopeDispose,
	ref,
	shallowRef,
	toValue,
	watch,
	watchEffect,
	type MaybeRefOrGetter,
} from 'vue';

import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';

import { getAgentTestWorldList } from './useAgentApi';

/** The test chat of an agent that the builder shows. Absent `testChatId`: no message yet. */
export interface TestWorldChat {
	projectId: string;
	agentId: string;
	testChatId?: string;
}

const shownTestChat = shallowRef<TestWorldChat | null>(null);

/**
 * Tells the node tools of the agent which test chat the builder shows. While it shows one, the
 * node setting lists of these tools come from the world of the chat.
 */
export function useShownTestChat(chat: MaybeRefOrGetter<TestWorldChat | null>) {
	let shown: TestWorldChat | null = null;
	watchEffect(() => {
		shown = toValue(chat);
		shownTestChat.value = shown;
	});
	onScopeDispose(() => {
		if (shownTestChat.value === shown) shownTestChat.value = null;
	});
}

/**
 * While the builder shows a test chat of the agent, the dropdowns, resource locators and resource
 * mappers of its node tools load from the test world of that chat, never from the real service.
 * `hint` tells why lists are empty: each different hint of the lists of the form, once.
 * `onTestWorldList` gets the items that the test world served, not those that a node has itself.
 */
export function useTestWorldNodeParameterLists(
	agentId: MaybeRefOrGetter<string | undefined>,
	onTestWorldList: (path: string, items: INodePropertyOptions[]) => void,
) {
	const nodeTypesStore = useNodeTypesStore();
	const rootStore = useRootStore();
	const i18n = useI18n();
	// One hint for each list, so that a load of one list keeps the hint of another list.
	const hints = ref<Record<string, string>>({});
	const hint = computed(() => {
		const shown = [...new Set(Object.values(hints.value))];
		return shown.length > 0 ? shown.join(' ') : undefined;
	});

	watch(
		() => {
			const chat = shownTestChat.value;
			return chat && chat.agentId === toValue(agentId) ? chat : null;
		},
		(chat, _previous, onCleanup) => {
			hints.value = {};
			if (!chat) return;
			let current = true;
			const load = async <T>(
				path: string,
				request: Promise<AgentTestWorldLookupResponse<T>>,
				itemsOf: (result: T) => INodePropertyOptions[] = () => [],
			): Promise<T> => {
				const { result, hint: reason, fromTestWorld } = await request;
				// A list of the chat that the builder showed before never reaches the settings.
				if (!current) throw new Error(i18n.baseText('agents.toolConfig.testWorldListStale'));
				const { [path]: _replaced, ...others } = hints.value;
				hints.value = reason ? { ...others, [path]: reason } : others;
				if (fromTestWorld) onTestWorldList(path, itemsOf(result));
				return result;
			};
			const { projectId, testChatId } = chat;
			const context = rootStore.restApiContext;
			const id = chat.agentId;
			const restoreSource = nodeTypesStore.setParameterListSource({
				getOptions: async (payload) =>
					await load(
						payload.path,
						getAgentTestWorldList(context, projectId, id, 'options', { ...payload, testChatId }),
						(options) => options,
					),
				getResourceLocatorResults: async (payload) =>
					await load(
						payload.path,
						getAgentTestWorldList(context, projectId, id, 'resource-locator-results', {
							...payload,
							testChatId,
						}),
						({ results }) => results,
					),
				getResourceMapperFields: async (payload) =>
					await load(
						payload.path,
						getAgentTestWorldList(context, projectId, id, 'resource-mapper-fields', {
							...payload,
							testChatId,
						}),
					),
			});
			onCleanup(() => {
				current = false;
				restoreSource();
			});
		},
		{ immediate: true },
	);

	return { hint };
}
