import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	defaultAgentSessionFilters,
	type listThreads as listThreadsApi,
	type AgentExecutionThread,
	type AgentSessionFilters,
	type ThreadsPage,
} from '../composables/useAgentThreadsApi';
import { useAgentSessionsStore } from '../agentSessions.store';
import type { PushMessage } from '@n8n/api-types';

const { listThreads, listPreviewThreads } = vi.hoisted(() => ({
	listThreads: vi.fn(),
	listPreviewThreads: vi.fn(),
}));

vi.mock('../composables/useAgentThreadsApi', async (importOriginal) => ({
	...(await importOriginal()),
	listThreads: (...args: Parameters<typeof listThreadsApi>) => {
		if (args[3].previewOnly) return listPreviewThreads(...args);
		return listThreads(...args);
	},
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: '/rest' } }),
}));

const pushListeners = vi.hoisted(() => new Set<(event: PushMessage) => void>());

vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: () => ({
		addEventListener: (handler: (event: PushMessage) => void) => {
			pushListeners.add(handler);
			return () => pushListeners.delete(handler);
		},
	}),
}));

function pushTitle(threadId: string, title: string, agentId = 'agent-1') {
	for (const listener of pushListeners) {
		listener({
			type: 'agentThreadTitleUpdated',
			data: { projectId: 'project-1', agentId, threadId, title, emoji: '📦' },
		});
	}
}

function thread(id: string): AgentExecutionThread {
	return {
		id,
		canContinueInPreview: true,
		agentId: 'agent-1',
		agentName: 'Agent',
		parentThreadId: null,
		parentAgentId: null,
		projectId: 'project-1',
		taskId: null,
		sessionNumber: 1,
		title: id,
		emoji: null,
		totalPromptTokens: 0,
		totalCompletionTokens: 0,
		totalCost: 0,
		totalDuration: 0,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		failureSummary: null,
		status: 'succeeded',
	};
}

function page(ids: string[], nextCursor: string | null): ThreadsPage {
	return { threads: ids.map(thread), nextCursor };
}

describe('useAgentSessionsStore', () => {
	const errorFilters: AgentSessionFilters = {
		status: 'error',
		origin: 'slack',
		startDate: '',
		endDate: '',
	};

	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		pushListeners.clear();
		listPreviewThreads.mockReset().mockResolvedValue(page([], null));
	});

	describe('generated titles', () => {
		it('retitles the session in history and Preview when the title push arrives', async () => {
			const untitled = { ...thread('session-1'), title: null };
			listThreads.mockResolvedValueOnce({ threads: [untitled], nextCursor: null });
			listPreviewThreads.mockResolvedValueOnce({ threads: [untitled], nextCursor: null });
			const store = useAgentSessionsStore();
			await store.fetchThreads('project-1', 'agent-1');
			listPreviewThreads.mockClear();

			pushTitle('session-1', 'Refund policy question');

			expect(store.threads[0]).toMatchObject({ title: 'Refund policy question', emoji: '📦' });
			expect(store.previewThreads[0]).toMatchObject({ title: 'Refund policy question' });
			expect(listPreviewThreads).not.toHaveBeenCalled();
		});

		it('loads Preview again for a new session of the open agent', async () => {
			listThreads.mockResolvedValueOnce(page([], null));
			const store = useAgentSessionsStore();
			await store.fetchThreads('project-1', 'agent-1');
			listPreviewThreads.mockResolvedValueOnce(page(['new-session'], null));

			pushTitle('new-session', 'Refund policy question');
			await vi.waitFor(() =>
				expect(store.previewThreads.map(({ id }) => id)).toEqual(['new-session']),
			);

			expect(listPreviewThreads).toHaveBeenCalledTimes(2);
		});

		it('ignores a push for another agent', async () => {
			const untitled = { ...thread('session-1'), title: null };
			listThreads.mockResolvedValueOnce({ threads: [untitled], nextCursor: null });
			const store = useAgentSessionsStore();
			await store.fetchThreads('project-1', 'agent-1');
			listPreviewThreads.mockClear();

			pushTitle('session-1', 'Other agent', 'agent-2');

			expect(store.threads[0].title).toBeNull();
			expect(listPreviewThreads).not.toHaveBeenCalled();
		});
	});

	it('clears the current page while replacing it with filtered results', async () => {
		listThreads.mockResolvedValueOnce(page(['all-session'], 'all-cursor'));
		const filteredPage = Promise.withResolvers<ThreadsPage>();
		listThreads.mockReturnValueOnce(filteredPage.promise);
		const store = useAgentSessionsStore();
		await store.fetchThreads('project-1', 'agent-1');

		const request = store.setFilters('project-1', 'agent-1', errorFilters);

		expect(store.threads).toEqual([]);
		expect(store.nextCursor).toBeNull();
		filteredPage.resolve(page(['failed-session'], 'failed-cursor'));
		await request;

		expect(store.threads.map(({ id }) => id)).toEqual(['failed-session']);
		expect(store.nextCursor).toBe('failed-cursor');
	});

	it('loads Preview independently of history filters', async () => {
		listThreads.mockResolvedValueOnce({
			threads: [{ ...thread('shared'), canContinueInPreview: false }],
			nextCursor: null,
		});
		listPreviewThreads.mockResolvedValueOnce(page(['private'], null));
		const store = useAgentSessionsStore();
		await store.setFilters('project-1', 'agent-1', errorFilters);
		expect(store.threads.map(({ id }) => id)).toEqual(['shared']);
		expect(store.previewThreads.map(({ id }) => id)).toEqual(['private']);
		expect(listPreviewThreads).toHaveBeenCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1', {
			limit: 20,
			previewOnly: true,
		});

		store.upsertThread(thread('private'));
		for (const source of ['mcp', 'instance-ai']) {
			store.upsertThread({ ...thread(source), canContinueInPreview: false, source });
		}
		expect(store.previewThreads.map(({ id }) => id)).toEqual(['private']);
		expect(store.threads.map(({ id }) => id)).toEqual(['shared', 'private', 'mcp', 'instance-ai']);
	});

	it('keeps the latest Preview request in control after switching agents or resetting', async () => {
		const older = Promise.withResolvers<ThreadsPage>();
		const newer = Promise.withResolvers<ThreadsPage>();
		const resetResponse = Promise.withResolvers<ThreadsPage>();
		listThreads.mockResolvedValue(page([], null));
		listPreviewThreads.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
		const store = useAgentSessionsStore();
		const first = store.fetchThreads('project-1', 'agent-1');
		const second = store.fetchThreads('project-1', 'agent-2');
		older.resolve(page(['older'], null));
		await first;
		expect(store.previewLoading).toBe(true);
		newer.resolve(page(['newer'], null));
		await second;
		expect(store.previewThreads.map(({ id }) => id)).toEqual(['newer']);
		expect(store.previewLoading).toBe(false);
		listPreviewThreads.mockReturnValueOnce(resetResponse.promise);
		const pending = store.fetchThreads('project-1', 'agent-2');
		store.reset();
		resetResponse.resolve(page(['stale'], null));
		await pending;
		expect(store.previewThreads).toEqual([]);
		expect(store.previewLoading).toBe(false);
	});

	it('clears Preview loading after a failed request', async () => {
		listThreads.mockResolvedValue(page([], null));
		listPreviewThreads
			.mockRejectedValueOnce(new Error('Unavailable'))
			.mockResolvedValueOnce(page(['private'], null));
		const store = useAgentSessionsStore();

		await expect(store.fetchThreads('project-1', 'agent-1')).rejects.toThrow('Unavailable');
		expect(store.previewLoading).toBe(false);
		await store.refreshThreads('project-1', 'agent-1');

		expect(store.previewLoading).toBe(false);
		expect(store.previewThreads.map(({ id }) => id)).toEqual(['private']);
	});

	it('retains the active filter across refresh and pagination without changing it for overrides', async () => {
		const firstPageIds = Array.from({ length: 20 }, (_, index) => `failed-${index + 1}`);
		listThreads
			.mockResolvedValueOnce(page(firstPageIds, 'cursor-1'))
			.mockResolvedValueOnce(page(firstPageIds, 'cursor-1'))
			.mockResolvedValueOnce(page(['failed-21'], null))
			.mockResolvedValueOnce(page(['all-session'], null));
		const store = useAgentSessionsStore();

		await store.setFilters('project-1', 'agent-1', errorFilters);
		await store.refreshThreads('project-1', 'agent-1');
		await store.loadMore('project-1', 'agent-1');
		await store.fetchThreads('project-1', 'agent-1', {
			filters: defaultAgentSessionFilters(),
		});

		expect(listThreads.mock.calls.slice(0, 3).map((call) => call[3])).toEqual([
			{ limit: 20, filters: errorFilters },
			{ limit: 20, filters: errorFilters },
			{ limit: 20, cursor: 'cursor-1', filters: errorFilters },
		]);
		expect(store.filters).toEqual(errorFilters);
		expect(listThreads).toHaveBeenLastCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1', {
			limit: 20,
			filters: defaultAgentSessionFilters(),
		});
	});

	it('removes a loaded tail session that no longer matches on refresh', async () => {
		const firstPageIds = Array.from({ length: 20 }, (_, index) => `failed-${index + 1}`);
		listThreads
			.mockResolvedValueOnce(page(firstPageIds, 'cursor-1'))
			.mockResolvedValueOnce(page(['matching-tail', 'stale-tail'], 'cursor-2'))
			.mockResolvedValueOnce(
				page([...firstPageIds, 'matching-tail', 'replacement-tail'], 'refreshed-cursor'),
			);
		const store = useAgentSessionsStore();

		await store.setFilters('project-1', 'agent-1', errorFilters);
		await store.loadMore('project-1', 'agent-1');
		await store.refreshThreads('project-1', 'agent-1');

		expect(listThreads).toHaveBeenLastCalledWith({ baseUrl: '/rest' }, 'project-1', 'agent-1', {
			limit: 22,
			filters: errorFilters,
		});
		expect(store.threads.map(({ id }) => id)).toEqual([
			...firstPageIds,
			'matching-tail',
			'replacement-tail',
		]);
		expect(store.nextCursor).toBe('refreshed-cursor');
	});

	it('keeps a page loaded while a background refresh is in flight', async () => {
		const firstPageIds = Array.from({ length: 20 }, (_, index) => `session-${index + 1}`);
		const refreshedPage = Promise.withResolvers<ThreadsPage>();
		const nextPage = Promise.withResolvers<ThreadsPage>();
		listThreads
			.mockResolvedValueOnce(page(firstPageIds, 'cursor-1'))
			.mockReturnValueOnce(refreshedPage.promise)
			.mockReturnValueOnce(nextPage.promise);
		const store = useAgentSessionsStore();
		await store.fetchThreads('project-1', 'agent-1');

		const refreshRequest = store.refreshThreads('project-1', 'agent-1');
		const loadMoreRequest = store.loadMore('project-1', 'agent-1');
		nextPage.resolve(page(['session-21'], 'cursor-2'));
		await loadMoreRequest;
		refreshedPage.resolve(page(firstPageIds, 'cursor-1'));
		await refreshRequest;

		expect(store.threads.map(({ id }) => id)).toEqual([...firstPageIds, 'session-21']);
		expect(store.nextCursor).toBe('cursor-2');
	});

	it('requests Preview with previewOnly on load and on each background refresh', async () => {
		listThreads
			.mockResolvedValueOnce(page(['history'], null))
			.mockResolvedValueOnce(page(['history'], null));
		listPreviewThreads.mockResolvedValue(page(['private'], null));
		const store = useAgentSessionsStore();

		await store.fetchThreads('project-1', 'agent-1');
		await store.refreshThreads('project-1', 'agent-1');

		expect(listPreviewThreads).toHaveBeenCalledTimes(2);
		for (const call of listPreviewThreads.mock.calls) {
			expect(call).toEqual([
				{ baseUrl: '/rest' },
				'project-1',
				'agent-1',
				{ limit: 20, previewOnly: true },
			]);
		}
		for (const [, , , options] of listThreads.mock.calls) {
			expect(options).not.toHaveProperty('previewOnly');
		}
		expect(store.previewThreads.map(({ id }) => id)).toEqual(['private']);
	});

	it('keeps the newest result when background refreshes overlap', async () => {
		const initialIds = Array.from({ length: 20 }, (_, index) => `session-${index + 1}`);
		const olderRefresh = Promise.withResolvers<ThreadsPage>();
		const newerRefresh = Promise.withResolvers<ThreadsPage>();
		listThreads
			.mockResolvedValueOnce(page(initialIds, 'cursor-1'))
			.mockReturnValueOnce(olderRefresh.promise)
			.mockReturnValueOnce(newerRefresh.promise);
		const store = useAgentSessionsStore();
		await store.fetchThreads('project-1', 'agent-1');

		const olderRequest = store.refreshThreads('project-1', 'agent-1');
		const newerRequest = store.refreshThreads('project-1', 'agent-1');
		newerRefresh.resolve(page(['newest', ...initialIds.slice(1)], 'cursor-1'));
		await newerRequest;
		olderRefresh.resolve(page(['stale', ...initialIds.slice(1)], 'cursor-1'));
		await olderRequest;

		expect(store.threads.map(({ id }) => id)).toEqual(['newest', ...initialIds.slice(1)]);
	});

	it('ignores a stale response from an earlier filter', async () => {
		const errorPage = Promise.withResolvers<ThreadsPage>();
		const runningPage = Promise.withResolvers<ThreadsPage>();
		listThreads.mockReturnValueOnce(errorPage.promise).mockReturnValueOnce(runningPage.promise);
		const store = useAgentSessionsStore();

		const firstRequest = store.setFilters('project-1', 'agent-1', errorFilters);
		const secondRequest = store.setFilters('project-1', 'agent-1', {
			...errorFilters,
			status: 'running',
		});
		runningPage.resolve(page(['running-session'], null));
		await secondRequest;
		errorPage.resolve(page(['error-session'], null));
		await firstRequest;

		expect(store.threads.map(({ id }) => id)).toEqual(['running-session']);
	});
});

describe('useAgentSessionsStore scope', () => {
	const errorFilters: AgentSessionFilters = {
		status: 'error',
		origin: 'all',
		startDate: '',
		endDate: '',
	};

	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		listPreviewThreads.mockReset().mockResolvedValue(page([], null));
	});

	it('sends the scope with the other filters, and pages with the cursor of the filtered list', async () => {
		listThreads
			.mockResolvedValueOnce(page(['gold-1'], 'cursor-1'))
			.mockResolvedValueOnce(page(['gold-2'], null));
		const store = useAgentSessionsStore();
		store.filters = errorFilters;

		await store.setScope('project-1', 'agent-1', ['gold-1', 'gold-2']);
		await store.loadMore('project-1', 'agent-1');

		const scoped = { ...errorFilters, sessionIds: ['gold-1', 'gold-2'] };
		expect(listThreads.mock.calls.map((call) => call[3])).toEqual([
			{ limit: 20, filters: scoped },
			{ limit: 20, cursor: 'cursor-1', filters: scoped },
		]);
		expect(store.threads.map(({ id }) => id)).toEqual(['gold-1', 'gold-2']);
		// Everything that matches is shown, so there is no next page.
		expect(store.nextCursor).toBeNull();
		// The filters of the user stay as they were.
		expect(store.filters).toEqual(errorFilters);
	});

	it('intersects the scope with the session IDs that the user filters by', async () => {
		listThreads.mockResolvedValue(page([], null));
		const store = useAgentSessionsStore();
		store.filters = { ...errorFilters, sessionIds: ['gold-2', 'other'] };

		await store.setScope('project-1', 'agent-1', ['gold-1', 'gold-2']);

		expect(listThreads.mock.calls[0][3]).toEqual({
			limit: 20,
			filters: { ...errorFilters, sessionIds: ['gold-2'] },
		});
	});

	it('keeps the scope when the filters change, and loads the list without it when it ends', async () => {
		listThreads.mockResolvedValue(page([], null));
		const store = useAgentSessionsStore();

		await store.setScope('project-1', 'agent-1', ['gold-1']);
		await store.setFilters('project-1', 'agent-1', errorFilters);
		await store.setScope('project-1', 'agent-1', null);

		expect(listThreads.mock.calls.map((call) => call[3].filters)).toEqual([
			{ ...defaultAgentSessionFilters(), sessionIds: ['gold-1'] },
			{ ...errorFilters, sessionIds: ['gold-1'] },
			errorFilters,
		]);
	});

	it('does not apply the scope of one agent to another agent', async () => {
		listThreads.mockResolvedValue(page([], null));
		const store = useAgentSessionsStore();

		await store.setScope('project-1', 'agent-1', ['gold-1']);
		await store.fetchThreads('project-1', 'agent-2');

		expect(listThreads.mock.calls[1][2]).toBe('agent-2');
		expect(listThreads.mock.calls[1][3].filters).toEqual(defaultAgentSessionFilters());
	});
});
