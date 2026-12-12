import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { N8nIcon } from '@n8n/design-system';
import type { CommandGroup, CommandBarItem, CommandBarSearchRequest } from '../types';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import { useInstanceAiSettingsStore } from '@/features/ai/instanceAi/instanceAiSettings.store';
import { useAssistantAgentThreadsStore } from '@/features/ai/instanceAi/assistantAgent/assistantAgentThreads.store';
import { INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import { useInstanceAiAvailable } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import {
	chatItemRoute,
	chatItemTitle,
	mergeRecentChats,
} from '@/features/agents/n8nChatPage/mergeRecentChats';
import { paginate, rankItems } from '../commandBar.utils';

const NAME_KEYWORDS = [
	'assistant',
	'ai assistant',
	'instance ai',
	'ai',
	'agent',
	'n8n agent',
	'chat',
];

export function useInstanceAiCommands(): CommandGroup {
	const i18n = useI18n();
	const router = useRouter();
	const instanceAiStore = useInstanceAiStore();
	const instanceAiSettingsStore = useInstanceAiSettingsStore();
	const assistantAgentThreadsStore = useAssistantAgentThreadsStore();
	const isInstanceAiAvailable = useInstanceAiAvailable();

	// shortcut: lists only the threads the stores load (the 100 most recent, plus the
	// sidebar's 10 most recent Assistant agent threads), switch to the thread history
	// endpoints if users need to find older threads.
	const threadItems = computed<CommandBarItem[]>(() =>
		mergeRecentChats(instanceAiStore.threads, [], {
			limit: Number.POSITIVE_INFINITY,
			assistantAgentThreads: instanceAiSettingsStore.isAssistantAgentEnabled
				? assistantAgentThreadsStore.knownThreads
				: [],
		}).map((item): CommandBarItem => {
			const location = chatItemRoute(item);
			return {
				id: item.thread.id,
				title: chatItemTitle(item, i18n),
				icon: { type: 'icon', value: 'message-square' },
				timestamp: item.thread.updatedAt,
				href: router.resolve(location).href,
				handler: () => {
					void router.push(location);
				},
			};
		}),
	);

	const commands = computed<CommandBarItem[]>(() => {
		if (!isInstanceAiAvailable.value) return [];

		return [
			{
				id: 'instance-ai-new-thread',
				title: i18n.baseText('commandBar.instanceAi.newChat'),
				section: i18n.baseText('commandBar.sections.instanceAi'),
				handler: () => {
					void router.push({ name: INSTANCE_AI_VIEW });
				},
				icon: {
					component: N8nIcon,
					props: { icon: 'n8n-assistant' },
				},
				keywords: [...NAME_KEYWORDS, 'open', 'view', 'new', 'conversation', 'thread'],
			},
		];
	});

	return {
		commands,
		source: {
			id: 'assistant',
			title: i18n.baseText('commandBar.sections.instanceAi'),
			isRemote: false,
			isAvailable: () => isInstanceAiAvailable.value,
			search: ({ query, offset, limit }: CommandBarSearchRequest) =>
				paginate(rankItems(threadItems.value, query), { offset, limit }),
		},
		async initialize() {
			if (!isInstanceAiAvailable.value) return;
			await Promise.all([
				instanceAiStore.loadThreads(),
				instanceAiSettingsStore.isAssistantAgentEnabled
					? assistantAgentThreadsStore.fetchRecent()
					: undefined,
			]);
		},
	};
}
