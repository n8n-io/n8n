import { N8nIcon, N8nInput } from '@n8n/design-system';
import { useUsersStore } from '@n8n/stores/users.store';
import userEvent from '@testing-library/user-event';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { shallowMount } from '@vue/test-utils';
import { mockedStore } from '@/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import RecentChatIcon from '@/features/agents/n8nChatPage/components/RecentChatIcon.vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, reactive, ref } from 'vue';
import InstanceAiThreadsView from '../InstanceAiThreadsView.vue';

type Row = { id: string; title: string; createdAt: string; updatedAt: string };

function emptyHistory(search = '') {
	return { search, threads: [] as Row[], hasMore: true, loading: false, error: false };
}

const store = reactive({
	threadHistory: emptyHistory(),
	loadThreadHistoryPage: vi.fn(),
	resetThreadHistory: vi.fn((search = '') => {
		store.threadHistory = emptyHistory(search);
	}),
	renameThread: vi.fn(),
	deleteThread: vi.fn(),
});

const agentThreadsStore = reactive({ deletedThreadIds: new Set<string>(), deleteThread: vi.fn() });
const assistantAgentThreadsStore = reactive({
	deletedThreadIds: new Set<string>(),
	deleteThread: vi.fn(),
	renameThread: vi.fn(),
	remember: vi.fn(),
	renamedTitles: new Map<string, string>(),
	knownThreads: [],
});
const settingsStore = reactive({ isAssistantAgentEnabled: false });

vi.mock('../instanceAi.store', () => ({ useInstanceAiStore: () => store }));
vi.mock('@/features/agents/n8nChatPage/n8nChatThreads.store', () => ({
	useAgentN8nChatThreadsStore: () => agentThreadsStore,
}));
vi.mock('../assistantAgent/assistantAgentThreads.store', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useAssistantAgentThreadsStore: () => assistantAgentThreadsStore,
}));
vi.mock('../instanceAiSettings.store', () => ({ useInstanceAiSettingsStore: () => settingsStore }));
vi.mock('vue-router', () => ({
	useRouter: () => ({ push: vi.fn() }),
	useRoute: () => ({ name: undefined, params: {}, query: {}, path: '/' }),
}));

// Flag off by default, matching production until the 125_agents_n8n_chat experiment
// is on — the agent side of `useMergedChatHistory` is covered separately.
const n8nChatFlag = ref(false);
vi.mock('@/features/agents/composables/useAgentsN8nChatFlag', () => ({
	useAgentsN8nChatFlag: () => n8nChatFlag,
}));

vi.mock('@/features/agents/composables/useAgentsN8nChatVariantC', () => ({
	useAgentsInChat: () => n8nChatFlag,
}));

const listN8nChatThreadsMock = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
const listSystemAgentThreadsMock = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
vi.mock('@/features/agents/composables/useAgentApi', () => ({
	listN8nChatThreads: (...args: unknown[]) => listN8nChatThreadsMock(...args),
	listSystemAgentThreads: (...args: unknown[]) => listSystemAgentThreadsMock(...args),
}));
vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest', pushRef: 'push-1' } }),
}));
const { showError, showMessage } = vi.hoisted(() => ({
	showError: vi.fn(),
	showMessage: vi.fn(),
}));

vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError, showMessage }) }));
vi.mock('@/app/composables/useDocumentTitle', () => ({
	useDocumentTitle: () => ({ set: vi.fn() }),
}));
vi.mock('@/app/composables/useIntersectionObserver', () => ({
	useIntersectionObserver: () => ({ observe: vi.fn() }),
}));

function mountView() {
	return shallowMount(InstanceAiThreadsView, {
		attachTo: document.body,
		global: {
			renderStubDefaultSlot: true,
			stubs: { RouterLink: { template: '<a><slot /></a>' } },
		},
	});
}

describe('InstanceAiThreadsView', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		setActivePinia(createTestingPinia());
		store.resetThreadHistory();
		n8nChatFlag.value = false;
		vi.clearAllMocks();
		listN8nChatThreadsMock.mockResolvedValue({ data: [], nextCursor: null });
		agentThreadsStore.deleteThread.mockReset();
		agentThreadsStore.deletedThreadIds.clear();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('loads the first page on mount and renders the rows', async () => {
		const wrapper = mountView();
		expect(store.loadThreadHistoryPage).toHaveBeenCalledTimes(1);

		store.threadHistory.threads = [
			{ id: 'a', title: 'Alpha', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
			{ id: 'b', title: 'Beta', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
		];
		store.threadHistory.hasMore = false;
		await nextTick();

		const rows = wrapper.findAll('[data-test-id="instance-ai-history-thread"]');
		expect(rows.map((row) => row.text())).toEqual([
			expect.stringContaining('Alpha'),
			expect.stringContaining('Beta'),
		]);
	});

	it('shows the generic message icon, not the agent icon, with the flag off', async () => {
		store.threadHistory.threads = [
			{ id: 'a', title: 'Alpha', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
		];
		store.threadHistory.hasMore = false;
		const wrapper = mountView();
		await nextTick();

		expect(wrapper.findComponent(RecentChatIcon).exists()).toBe(false);
		expect(wrapper.findComponent(N8nIcon).props('icon')).toBe('message-circle');
	});

	it('offers a retry after a failed page', async () => {
		const wrapper = mountView();
		store.threadHistory.error = true;
		await nextTick();

		expect(wrapper.text()).toContain("Couldn't load chats");
		await wrapper.find('[data-test-id="instance-ai-threads-retry"]').trigger('click');
		expect(store.loadThreadHistoryPage).toHaveBeenCalledTimes(2);
	});

	it('restarts the list with the debounced search text', async () => {
		const wrapper = mountView();
		wrapper.findComponent(N8nInput).vm.$emit('update:modelValue', ' invoice ');
		await nextTick();
		expect(store.resetThreadHistory).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(1000);
		expect(store.resetThreadHistory).toHaveBeenCalledWith('invoice');
		expect(store.loadThreadHistoryPage).toHaveBeenCalledTimes(2);
	});

	it('drops a search that is still debouncing when the page is left', async () => {
		const wrapper = mountView();
		wrapper.findComponent(N8nInput).vm.$emit('update:modelValue', 'invoice');
		await nextTick();
		wrapper.unmount();

		await vi.advanceTimersByTimeAsync(1000);
		expect(store.resetThreadHistory).toHaveBeenCalledTimes(1);
		expect(store.threadHistory.search).toBe('');
		expect(store.loadThreadHistoryPage).toHaveBeenCalledTimes(1);
	});

	it('clears the history when the page is left', () => {
		mountView().unmount();
		expect(store.resetThreadHistory).toHaveBeenCalledTimes(1);
		expect(store.threadHistory.search).toBe('');
	});

	async function startRename() {
		const wrapper = mountView();
		store.threadHistory.threads = [
			{ id: 'a', title: 'Alpha', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
		];
		store.threadHistory.hasMore = false;
		await nextTick();
		wrapper.findComponent({ name: 'ActionDropdown' }).vm.$emit('select', 'rename');
		await nextTick();
		await nextTick();
		const input = wrapper.find<HTMLInputElement>('input[type="text"]');
		return { wrapper, input };
	}

	it('keeps every typed character in the rename input and saves on Enter', async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { wrapper, input } = await startRename();
		expect(input.element).toHaveFocus();

		await user.keyboard('Invoices');
		expect(input.element.value).toBe('Invoices');

		await user.keyboard('{Enter}');
		expect(store.renameThread).toHaveBeenCalledWith('a', 'Invoices');
		await vi.waitFor(() => {
			expect(showMessage).toHaveBeenCalledWith({ type: 'success', title: 'Chat renamed' });
		});
		wrapper.unmount();
	});

	it('saves the rename when the input loses focus', async () => {
		const { wrapper, input } = await startRename();

		await input.setValue('Invoices');
		await input.trigger('blur');

		expect(store.renameThread).toHaveBeenCalledTimes(1);
		expect(store.renameThread).toHaveBeenCalledWith('a', 'Invoices');
		await vi.waitFor(() => {
			expect(showMessage).toHaveBeenCalledWith({ type: 'success', title: 'Chat renamed' });
		});
		wrapper.unmount();
	});

	describe('with the Assistant agent on', () => {
		const agentThread = {
			id: 'aa1',
			title: 'Agent runtime chat',
			updatedAt: '2026-01-03T00:00:00.000Z',
			projectId: 'project-1',
		};

		beforeEach(() => {
			assistantAgentThreadsStore.deletedThreadIds.clear();
			settingsStore.isAssistantAgentEnabled = true;
			store.threadHistory.threads = [
				{ id: 'a', title: 'Assistant chat', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
			];
			store.threadHistory.hasMore = false;
			listSystemAgentThreadsMock.mockResolvedValue({ data: [agentThread], nextCursor: null });
		});

		afterEach(() => {
			settingsStore.isAssistantAgentEnabled = false;
			listSystemAgentThreadsMock.mockResolvedValue({ data: [], nextCursor: null });
		});

		it('merges Assistant agent threads into the list by updatedAt', async () => {
			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			const rows = wrapper.findAll('[data-test-id="instance-ai-history-thread"]');
			expect(rows.map((row) => row.text())).toEqual([
				expect.stringContaining('Agent runtime chat'),
				expect.stringContaining('Assistant chat'),
			]);
			expect(listSystemAgentThreadsMock).toHaveBeenCalledWith(
				expect.anything(),
				'assistant',
				expect.objectContaining({ limit: 30 }),
			);
		});

		it('deletes an Assistant agent thread through its own store', async () => {
			assistantAgentThreadsStore.deleteThread.mockImplementation(async (thread: { id: string }) => {
				assistantAgentThreadsStore.deletedThreadIds.add(thread.id);
				return true;
			});
			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			const [agentDropdown] = wrapper.findAllComponents({ name: 'ActionDropdown' });
			agentDropdown.vm.$emit('select', 'delete');
			await nextTick();
			await nextTick();

			expect(assistantAgentThreadsStore.deleteThread).toHaveBeenCalledWith(agentThread);
			expect(store.deleteThread).not.toHaveBeenCalled();
			expect(agentThreadsStore.deleteThread).not.toHaveBeenCalled();
			expect(wrapper.findAll('[data-test-id="instance-ai-history-thread"]')).toHaveLength(1);
		});

		it('renames an Assistant agent thread through its own store', async () => {
			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			const [agentDropdown] = wrapper.findAllComponents({ name: 'ActionDropdown' });
			agentDropdown.vm.$emit('select', 'rename');
			await nextTick();
			const input = wrapper.find<HTMLInputElement>('input[type="text"]');
			expect(input.element.value).toBe('Agent runtime chat');

			await input.setValue('Invoices');
			await input.trigger('keydown', { key: 'Enter' });

			expect(assistantAgentThreadsStore.renameThread).toHaveBeenCalledWith('aa1', 'Invoices');
			expect(store.renameThread).not.toHaveBeenCalled();
			await vi.waitFor(() => {
				expect(showMessage).toHaveBeenCalledWith({ type: 'success', title: 'Chat renamed' });
			});
		});
	});

	describe('with the n8n Chat flag on', () => {
		beforeEach(() => {
			n8nChatFlag.value = true;
			mockedStore(useUsersStore).currentUser = { globalScopes: ['agent:execute'] } as never;
			mockedStore(useProjectsStore).myProjects = [];
		});

		it('keeps agent threads out when the user cannot execute an agent', async () => {
			mockedStore(useUsersStore).currentUser = { globalScopes: [] } as never;
			store.threadHistory.threads = [
				{ id: 'a', title: 'Assistant chat', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
			];
			store.threadHistory.hasMore = false;

			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			expect(listN8nChatThreadsMock).not.toHaveBeenCalled();
			expect(wrapper.text()).not.toContain('Agent chat');
			expect(wrapper.findComponent(RecentChatIcon).exists()).toBe(false);
			expect(wrapper.findComponent(N8nIcon).props('icon')).toBe('message-circle');
		});

		it('merges agent threads into the list by updatedAt, each with its own actions menu', async () => {
			store.threadHistory.threads = [
				{ id: 'a', title: 'Assistant chat', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
			];
			store.threadHistory.hasMore = false;
			listN8nChatThreadsMock.mockResolvedValueOnce({
				data: [
					{
						id: 'g1',
						title: 'Agent chat',
						updatedAt: '2026-01-03T00:00:00.000Z',
						agent: { id: 'agent-1', name: 'Support', projectId: 'project-1' },
					},
				],
				nextCursor: null,
			});
			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			const rows = wrapper.findAll('[data-test-id="instance-ai-history-thread"]');
			expect(rows.map((row) => row.text())).toEqual([
				expect.stringContaining('Agent chat'),
				expect.stringContaining('Assistant chat'),
			]);
			// Both rows get their own actions menu now (the agent row: delete only).
			expect(wrapper.findAllComponents({ name: 'ActionDropdown' })).toHaveLength(2);
		});

		it('deletes an agent thread through the agent threads store and drops it from the list', async () => {
			const agentThread = {
				id: 'g1',
				title: 'Agent chat',
				updatedAt: '2026-01-03T00:00:00.000Z',
				agent: { id: 'agent-1', name: 'Support', projectId: 'project-1' },
			};
			store.threadHistory.threads = [
				{ id: 'a', title: 'Assistant chat', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
			];
			store.threadHistory.hasMore = false;
			listN8nChatThreadsMock.mockResolvedValueOnce({ data: [agentThread], nextCursor: null });
			// The pager drops a row by watching `deletedThreadIds`, so the mock must fill it
			// in, same as the real action does.
			agentThreadsStore.deleteThread.mockImplementation(async (thread: { id: string }) => {
				agentThreadsStore.deletedThreadIds.add(thread.id);
				return true;
			});
			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			const [agentDropdown] = wrapper.findAllComponents({ name: 'ActionDropdown' });
			agentDropdown.vm.$emit('select', 'delete');
			await nextTick();
			await nextTick();

			expect(agentThreadsStore.deleteThread).toHaveBeenCalledWith(agentThread);
			expect(store.deleteThread).not.toHaveBeenCalled();
			await vi.waitFor(() => {
				const remainingRows = wrapper.findAll('[data-test-id="instance-ai-history-thread"]');
				expect(remainingRows.map((row) => row.text())).toEqual([
					expect.stringContaining('Assistant chat'),
				]);
			});
		});

		it('shows the error and a retry when only the agent fetch fails', async () => {
			store.threadHistory.threads = [
				{ id: 'a', title: 'Assistant chat', createdAt: '2026-01-01', updatedAt: '2026-01-02' },
			];
			store.threadHistory.hasMore = false;
			listN8nChatThreadsMock.mockRejectedValueOnce(new Error('network down'));
			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			expect(wrapper.text()).toContain("Couldn't load chats");
			await wrapper.find('[data-test-id="instance-ai-threads-retry"]').trigger('click');
			// Retry re-fetches both sources.
			expect(store.loadThreadHistoryPage).toHaveBeenCalledTimes(2);
			expect(listN8nChatThreadsMock).toHaveBeenCalledTimes(2);
		});

		it('shows a fallback title and the agent icon for an untitled agent thread', async () => {
			listN8nChatThreadsMock.mockResolvedValueOnce({
				data: [
					{
						id: 'g1',
						title: null,
						updatedAt: '2026-01-03T00:00:00.000Z',
						agent: { id: 'agent-1', name: 'Support', projectId: 'project-1' },
					},
				],
				nextCursor: null,
			});
			store.threadHistory.hasMore = false;
			const wrapper = mountView();
			await vi.advanceTimersByTimeAsync(0);

			expect(wrapper.text()).toContain('New conversation');
			expect(wrapper.findComponent(RecentChatIcon).props('item')).toMatchObject({ kind: 'agent' });
		});
	});
});
