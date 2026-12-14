import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computed, ref } from 'vue';
import type { InstanceAiThreadSummary, SystemAgentThreadSummary } from '@n8n/api-types';
import { INSTANCE_AI_THREAD_VIEW, INSTANCE_AI_VIEW } from '@/features/ai/instanceAi/constants';
import { useInstanceAiCommands } from './useInstanceAiCommands';

const routerPushMock = vi.fn();
vi.mock('vue-router', () => ({
	useRouter: () => ({
		push: routerPushMock,
		resolve: (location: { params: { threadId: string } }) => ({
			href: `/assistant/${location.params.threadId}`,
		}),
	}),
}));

vi.mock('@n8n/i18n', async (importOriginal) => ({
	...(await importOriginal()),
	useI18n: () => ({ baseText: (key: string) => key }),
}));

const isAvailable = ref(true);
vi.mock('@/features/ai/instanceAi/composables/useInstanceAiAvailability', () => ({
	useInstanceAiAvailable: () => computed(() => isAvailable.value),
}));

const threads = ref<InstanceAiThreadSummary[]>([]);
const loadThreads = vi.fn();
vi.mock('@/features/ai/instanceAi/instanceAi.store', () => ({
	useInstanceAiStore: () => ({
		get threads() {
			return threads.value;
		},
		loadThreads,
	}),
}));

const isAssistantAgentEnabled = ref(false);
vi.mock('@/features/ai/instanceAi/instanceAiSettings.store', () => ({
	useInstanceAiSettingsStore: () => ({
		get isAssistantAgentEnabled() {
			return isAssistantAgentEnabled.value;
		},
	}),
}));

const agentThreads = ref<SystemAgentThreadSummary[]>([]);
const fetchRecent = vi.fn();
vi.mock('@/features/ai/instanceAi/assistantAgent/assistantAgentThreads.store', () => ({
	useAssistantAgentThreadsStore: () => ({
		get knownThreads() {
			return agentThreads.value;
		},
		fetchRecent,
	}),
}));

const thread = (id: string, title: string): InstanceAiThreadSummary => ({
	id,
	title,
	createdAt: '2026-12-01T10:00:00.000Z',
	updatedAt: '2026-12-02T10:00:00.000Z',
});

const searchThreads = (query = '') =>
	useInstanceAiCommands().source?.search({ query, offset: 0, limit: 20 });

describe('useInstanceAiCommands', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		isAvailable.value = true;
		isAssistantAgentEnabled.value = false;
		agentThreads.value = [
			{
				id: 'agent-thread',
				title: null,
				firstMessage: 'Summarize my inbox',
				updatedAt: '2026-12-03T10:00:00.000Z',
				projectId: 'project-1',
			},
		];
		threads.value = [
			thread('thread-1', 'Build Stripe invoice sync'),
			thread('thread-2', 'Debug HubSpot retries'),
		];
	});

	it('has one command that opens a new Assistant chat', async () => {
		const { commands } = useInstanceAiCommands();

		expect(commands.value.map(({ id }) => id)).toEqual(['instance-ai-new-thread']);

		await commands.value[0].handler?.();
		expect(routerPushMock).toHaveBeenCalledWith({ name: INSTANCE_AI_VIEW });
	});

	it('lists the Assistant threads in its tab and opens the selected one', async () => {
		const result = await searchThreads();

		expect(result?.items).toEqual([
			expect.objectContaining({
				id: 'thread-1',
				title: 'Build Stripe invoice sync',
				timestamp: '2026-12-02T10:00:00.000Z',
				href: '/assistant/thread-1',
			}),
			expect.objectContaining({ id: 'thread-2', title: 'Debug HubSpot retries' }),
		]);

		await result?.items[1].handler?.();
		expect(routerPushMock).toHaveBeenCalledWith({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: 'thread-2' },
		});
	});

	it('lists the Assistant agent threads too, newest first, when the Assistant agent is on', async () => {
		isAssistantAgentEnabled.value = true;
		const result = await searchThreads();

		expect(result?.items.map(({ id }) => id)).toEqual(['agent-thread', 'thread-1', 'thread-2']);
		expect(result?.items[0].title).toBe('Summarize my inbox');

		await result?.items[0].handler?.();
		expect(routerPushMock).toHaveBeenCalledWith({
			name: INSTANCE_AI_THREAD_VIEW,
			params: { threadId: 'agent-thread' },
		});
	});

	it('leaves out the Assistant agent threads when the Assistant agent is off', async () => {
		const result = await searchThreads();

		expect(result?.items.map(({ id }) => id)).toEqual(['thread-1', 'thread-2']);
	});

	it('searches the threads by title', async () => {
		const result = await searchThreads('hubspot');

		expect(result?.items.map(({ id }) => id)).toEqual(['thread-2']);
	});

	it('hides the command and the tab and loads nothing when the Assistant is unavailable', async () => {
		isAvailable.value = false;
		const { commands, source, initialize } = useInstanceAiCommands();
		await initialize?.();

		expect(commands.value).toEqual([]);
		expect(source?.isAvailable()).toBe(false);
		expect(loadThreads).not.toHaveBeenCalled();
		expect(fetchRecent).not.toHaveBeenCalled();
	});

	it('loads the threads when the Assistant is available', async () => {
		await useInstanceAiCommands().initialize?.();

		expect(loadThreads).toHaveBeenCalled();
		expect(fetchRecent).not.toHaveBeenCalled();
	});

	it('also loads the Assistant agent threads when the Assistant agent is on', async () => {
		isAssistantAgentEnabled.value = true;
		await useInstanceAiCommands().initialize?.();

		expect(loadThreads).toHaveBeenCalled();
		expect(fetchRecent).toHaveBeenCalled();
	});
});
