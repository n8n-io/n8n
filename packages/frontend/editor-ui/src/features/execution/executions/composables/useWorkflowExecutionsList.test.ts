import type { SerializedCursor } from '@n8n/api-types';
import { makeRestApiRequest } from '@n8n/rest-api-client';
import { createPinia, setActivePinia } from 'pinia';
import type { ExecutionStatus } from 'n8n-workflow';
import { effectScope } from 'vue';

import type {
	ExecutionSummaryWithScopes,
	IExecutionsListResponse,
} from '@/features/execution/executions/executions.types';
import { useWorkflowExecutionsList } from './useWorkflowExecutionsList';

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal()),
	makeRestApiRequest: vi.fn(),
}));

const cursor = (value: string) => value as SerializedCursor;

function execution(id: string, status: ExecutionStatus): ExecutionSummaryWithScopes {
	return {
		id,
		status,
		workflowId: 'wf-1',
		mode: 'manual',
		createdAt: new Date(Date.UTC(2024, 0, 1, 0, 0, Number(id))),
		startedAt: new Date(Date.UTC(2024, 0, 1, 0, 0, Number(id))),
		finished: status === 'success',
	} as ExecutionSummaryWithScopes;
}

function page(
	results: ExecutionSummaryWithScopes[],
	nextCursor: SerializedCursor | null = null,
): IExecutionsListResponse {
	return {
		results,
		nextCursor,
		count: results.length,
		estimated: false,
		concurrentExecutionsCount: 0,
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

function setVisibility(state: DocumentVisibilityState) {
	Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
	document.dispatchEvent(new Event('visibilitychange'));
}

function requestedPages() {
	return vi.mocked(makeRestApiRequest).mock.calls.map(([, , , body]) => body);
}

const scopes: Array<ReturnType<typeof effectScope>> = [];

function setup() {
	const scope = effectScope();
	scopes.push(scope);
	const list = scope.run(() => useWorkflowExecutionsList('wf-1'))!;
	return { list, scope };
}

describe('useWorkflowExecutionsList', () => {
	beforeEach(() => {
		setActivePinia(createPinia());
		vi.mocked(makeRestApiRequest).mockReset();
		setVisibility('visible');
	});

	afterEach(() => {
		scopes.splice(0).forEach((scope) => scope.stop());
		vi.useRealTimers();
	});

	it('requests the executions of the workflow without a project', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(page([]));
		const { list } = setup();

		await list.load();

		expect(requestedPages()[0]).toEqual(
			expect.objectContaining({ filter: { workflowId: 'wf-1' } }),
		);
	});

	it('splits current and completed executions', async () => {
		vi.mocked(makeRestApiRequest).mockResolvedValueOnce(
			page([
				execution('4', 'running'),
				execution('3', 'new'),
				execution('2', 'success'),
				execution('1', 'error'),
			]),
		);
		const { list } = setup();

		await list.load();

		expect(list.currentExecutions.value.map((e) => e.id)).toEqual(['4', '3']);
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['2', '1']);
	});

	it('appends a page on loadMore and stops at the last page', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('3', 'success')], cursor('second')))
			.mockResolvedValueOnce(page([execution('2', 'success')], cursor('third')))
			.mockResolvedValueOnce(page([execution('1', 'error')], null));
		const { list } = setup();

		await list.load();
		await list.loadMore();
		expect(requestedPages()[1]).toEqual(expect.objectContaining({ cursor: 'second' }));
		expect(list.hasMore.value).toBe(true);

		await list.loadMore();
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['3', '2', '1']);
		expect(list.hasMore.value).toBe(false);

		await list.loadMore();
		expect(makeRestApiRequest).toHaveBeenCalledTimes(3);
	});

	it('keeps the pages below the first on refresh', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('3', 'running')], cursor('second')))
			.mockResolvedValueOnce(page([execution('1', 'success')], cursor('third')))
			.mockResolvedValueOnce(
				page([execution('4', 'running'), execution('3', 'success')], cursor('new-second')),
			);
		const { list } = setup();

		await list.load();
		await list.loadMore();
		await list.refresh();

		expect(requestedPages()[2]).toEqual(expect.not.objectContaining({ cursor: expect.anything() }));
		expect(list.currentExecutions.value.map((e) => e.id)).toEqual(['4']);
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['3', '1']);
		expect(list.nextCursor.value).toBe('third');
	});

	it('keeps the current rows of later pages on refresh when a status filter is set', async () => {
		vi.mocked(makeRestApiRequest)
			.mockImplementation(async (_context, _method, url) => {
				const id = url.split('/').at(-1)!;
				return { ...execution(id, id === '6' ? 'success' : 'running'), data: '[{}]' };
			})
			.mockResolvedValueOnce(
				page([execution('6', 'running'), execution('5', 'running')], cursor('second')),
			)
			.mockResolvedValueOnce(
				page([execution('4', 'running'), execution('3', 'running')], cursor('third')),
			)
			.mockResolvedValueOnce(
				page([execution('7', 'running'), execution('5', 'running')], cursor('new-second')),
			);
		const { list } = setup();

		await list.setFilter({ status: ['running'] });
		await list.loadMore();
		await list.refresh();

		expect(list.currentExecutions.value.map((e) => e.id)).toEqual(['7', '5', '4', '3']);
		expect(list.completedExecutions.value).toEqual([]);
		expect(list.nextCursor.value).toBe('third');
	});

	it('drops a current row that left the first page on refresh without a status filter', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(
				page([execution('1', 'running'), execution('3', 'success')], cursor('second')),
			)
			.mockResolvedValueOnce(page([execution('3', 'success')], cursor('second')));
		const { list } = setup();

		await list.load();
		await list.refresh();

		expect(list.currentExecutions.value).toEqual([]);
	});

	it.each(['running', 'waiting'] as const)(
		'keeps an older %s execution in the list after it finishes outside the first page',
		async (status) => {
			const pending = execution('1', status);
			const newest = execution('3', 'success');
			vi.mocked(makeRestApiRequest)
				.mockResolvedValueOnce(
					page(status === 'running' ? [pending, newest] : [newest], cursor('second')),
				)
				.mockResolvedValueOnce(
					page(status === 'waiting' ? [pending] : [execution('2', 'success')], cursor('third')),
				)
				.mockResolvedValueOnce(page([newest], cursor('new-second')))
				.mockResolvedValueOnce({ ...execution('1', 'success'), data: '[{}]' });
			const { list } = setup();

			await list.load();
			await list.loadMore();
			await list.refresh();

			expect(list.currentExecutions.value).toEqual([]);
			expect(list.completedExecutions.value.map(({ id, status }) => [id, status])).toEqual(
				status === 'running'
					? [
							['3', 'success'],
							['2', 'success'],
							['1', 'success'],
						]
					: [
							['3', 'success'],
							['1', 'success'],
						],
			);
			expect(list.nextCursor.value).toBe('third');
		},
	);

	it('ignores a refresh response when a newer refresh started after it', async () => {
		const olderRefresh = deferred<IExecutionsListResponse>();
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('2', 'success'), execution('1', 'success')]))
			.mockReturnValueOnce(olderRefresh.promise)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce(page([execution('1', 'success')]));
		const { list } = setup();
		await list.load();

		const pendingRefresh = list.refresh();
		await list.remove('2');
		olderRefresh.resolve(page([execution('2', 'success'), execution('1', 'success')]));
		await pendingRefresh;

		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['1']);
		expect(list.isLoading.value).toBe(false);
	});

	it('drops a response when the filter changes while the request runs', async () => {
		const stale = deferred<IExecutionsListResponse>();
		vi.mocked(makeRestApiRequest)
			.mockReturnValueOnce(stale.promise)
			.mockResolvedValueOnce(page([execution('2', 'error')]));
		const { list } = setup();

		const staleLoad = list.load();
		await list.setFilter({ status: ['error'] });
		stale.resolve(page([execution('1', 'success')], cursor('stale')));
		await staleLoad;

		expect(requestedPages()[1]).toEqual(
			expect.objectContaining({ filter: { workflowId: 'wf-1', status: ['error'] } }),
		);
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['2']);
		expect(list.hasMore.value).toBe(false);
		expect(list.isLoading.value).toBe(false);
	});

	it('keeps the loaded rows until the first page for a new filter arrives', async () => {
		const filtered = deferred<IExecutionsListResponse>();
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('2', 'error'), execution('1', 'success')]))
			.mockReturnValueOnce(filtered.promise);
		const { list } = setup();
		await list.load();

		const filterChange = list.setFilter({ status: ['error'] });
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['2', '1']);

		filtered.resolve(page([execution('2', 'error')]));
		await filterChange;
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['2']);
	});

	it('replaces the rows when a refresh returns before the first page for a new filter', async () => {
		const filtered = deferred<IExecutionsListResponse>();
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('2', 'error'), execution('1', 'success')]))
			.mockReturnValueOnce(filtered.promise)
			.mockResolvedValueOnce(page([execution('2', 'error')]));
		const { list } = setup();
		await list.load();

		const filterChange = list.setFilter({ status: ['error'] });
		await list.refresh();
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['2']);

		filtered.resolve(page([execution('3', 'error')], cursor('stale')));
		await filterChange;
		expect(list.completedExecutions.value.map((e) => e.id)).toEqual(['2']);
		expect(list.hasMore.value).toBe(false);
	});

	it('shows the loading state only for the first page of a filter', async () => {
		const firstPage = deferred<IExecutionsListResponse>();
		const refreshPage = deferred<IExecutionsListResponse>();
		const filteredPage = deferred<IExecutionsListResponse>();
		vi.mocked(makeRestApiRequest)
			.mockReturnValueOnce(firstPage.promise)
			.mockReturnValueOnce(refreshPage.promise)
			.mockReturnValueOnce(filteredPage.promise);
		const { list } = setup();

		const load = list.load();
		expect(list.isLoading.value).toBe(true);
		firstPage.resolve(page([]));
		await load;

		const refresh = list.refresh();
		expect(list.isLoading.value).toBe(false);
		refreshPage.resolve(page([]));
		await refresh;

		const filterChange = list.setFilter({ status: ['error'] });
		expect(list.isLoading.value).toBe(true);
		filteredPage.resolve(page([]));
		await filterChange;
		expect(list.isLoading.value).toBe(false);
	});

	it('does not show the loading state on refresh after the first page fails', async () => {
		const refreshPage = deferred<IExecutionsListResponse>();
		vi.mocked(makeRestApiRequest)
			.mockRejectedValueOnce(new Error('network'))
			.mockReturnValueOnce(refreshPage.promise);
		const { list } = setup();
		await list.load();

		const refresh = list.refresh();
		expect(list.isLoading.value).toBe(false);
		refreshPage.resolve(page([]));
		await refresh;
	});

	it('clears the rows when the first page for a new filter fails', async () => {
		vi.mocked(makeRestApiRequest)
			.mockResolvedValueOnce(page([execution('1', 'success')]))
			.mockRejectedValueOnce(new Error('network'));
		const { list } = setup();
		await list.load();

		await list.setFilter({ status: ['error'] });

		expect(list.completedExecutions.value).toEqual([]);
		expect(list.error.value).toEqual(new Error('network'));
	});

	it('refreshes at each interval while polling', async () => {
		vi.useFakeTimers();
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([]));
		const { list } = setup();

		list.startPolling(4000);
		await vi.advanceTimersByTimeAsync(8000);

		expect(makeRestApiRequest).toHaveBeenCalledTimes(2);
	});

	it('stops polling when the scope is disposed', async () => {
		vi.useFakeTimers();
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([]));
		const { list, scope } = setup();

		list.startPolling(4000);
		scope.stop();
		await vi.advanceTimersByTimeAsync(12000);

		expect(makeRestApiRequest).not.toHaveBeenCalled();
	});

	it('stops polling while the page is hidden and resumes when it is visible', async () => {
		vi.useFakeTimers();
		vi.mocked(makeRestApiRequest).mockResolvedValue(page([]));
		const { list } = setup();

		list.startPolling(4000);
		setVisibility('hidden');
		await vi.advanceTimersByTimeAsync(12000);
		expect(makeRestApiRequest).not.toHaveBeenCalled();

		setVisibility('visible');
		await vi.advanceTimersByTimeAsync(0);
		expect(makeRestApiRequest).toHaveBeenCalledTimes(1);
	});
});
