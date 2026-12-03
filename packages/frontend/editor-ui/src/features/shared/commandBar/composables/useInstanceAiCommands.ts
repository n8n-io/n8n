import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useI18n } from '@n8n/i18n';
import { N8nIcon } from '@n8n/design-system';
import type { CommandGroup, CommandBarItem, CommandBarSearchRequest } from '../types';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import { INSTANCE_AI_VIEW, INSTANCE_AI_THREAD_VIEW } from '@/features/ai/instanceAi/constants';
import { useInstanceAiAvailable } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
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
	const isInstanceAiAvailable = useInstanceAiAvailable();

	// shortcut: lists only the threads the store loads (the 100 most recent),
	// switch to the thread history endpoint if users need to find older threads.
	const threadItems = computed<CommandBarItem[]>(() =>
		instanceAiStore.threads.map(
			(thread): CommandBarItem => ({
				id: thread.id,
				title: thread.title,
				icon: { type: 'icon', value: 'message-square' },
				timestamp: thread.updatedAt,
				handler: () => {
					void router.push({ name: INSTANCE_AI_THREAD_VIEW, params: { threadId: thread.id } });
				},
			}),
		),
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
			if (isInstanceAiAvailable.value) {
				await instanceAiStore.loadThreads();
			}
		},
	};
}
