import type {
	GetInboxSummaryResponse,
	InboxItem,
	InboxSelfHealingItem,
	InboxSourceType,
	InboxWorkflowReviewItem,
	ListInboxResponse,
	SelfHealingStatusDto,
} from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';

import * as api from './inbox.api';
import * as selfHealingApi from './self-healing/selfHealingResults.api';
import { createInboxListSlice, useInboxStore } from './inbox.store';

vi.mock('./inbox.api');
vi.mock('./self-healing/selfHealingResults.api');

const waitingOrClosedRequest = vi.fn<typeof api.fetchInbox>();
const authoredRequest = vi.fn<typeof api.fetchInbox>();

function result(id: string): InboxSelfHealingItem {
	return {
		id,
		type: 'self_healing_result',
		state: 'open',
		projectId: 'project',
		workflowId: 'workflow',
		workflowName: 'Workflow',
		summary: 'Review the proposed fix',
		outcome: 'fix_ready',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		completedAt: '2026-01-01T00:00:00.000Z',
	};
}
function page(
	data: InboxItem[] = [],
	overrides: Partial<ListInboxResponse> = {},
): ListInboxResponse {
	return {
		data,
		nextCursor: null,
		hasMore: false,
		partial: false,
		failedSources: [],
		disabledSources: [],
		...overrides,
	};
}
function summary(open: number, closed: number): GetInboxSummaryResponse {
	return { counts: { open, closed }, partial: false, failedSources: [], disabledSources: [] };
}
function enableInbox() {
	useSettingsStore().settings.inbox = {
		enabled: true,
		availableTypes: ['workflow_review', 'self_healing_result'],
		failedTypes: [],
	};
}

beforeEach(() => {
	vi.resetAllMocks();
	enableInbox();
	vi.mocked(api.fetchInboxSummary).mockResolvedValue(summary(2, 1));
	waitingOrClosedRequest.mockResolvedValue(page());
	authoredRequest.mockResolvedValue(page());
	vi.mocked(api.fetchInbox).mockImplementation(async (context, query) =>
		query.category === 'authored'
			? await authoredRequest(context, query)
			: await waitingOrClosedRequest(context, query),
	);
});

it('keeps known counts when a later summary request fails', async () => {
	const store = useInboxStore();
	await store.fetchSummary();
	vi.mocked(api.fetchInboxSummary).mockRejectedValueOnce(new Error('Summary unavailable'));
	await store.fetchSummary();
	expect(store.openCount).toBe(2);
	expect(store.closedCount).toBe(1);
});

describe('Inbox list requests', () => {
	it('waits for the list to sync promotion reviews before requesting counts', async () => {
		const pending = createDeferredPromise<ListInboxResponse>();
		waitingOrClosedRequest.mockReturnValueOnce(pending.promise);
		const store = useInboxStore();
		const refresh = store.refreshListAndSummary();
		expect(api.fetchInboxSummary).not.toHaveBeenCalled();

		pending.resolve(page());
		await refresh;
		expect(store.openCount).toBe(2);
	});

	it('keeps the counts empty when a logout resets the Inbox during a list load', async () => {
		const pending = createDeferredPromise<ListInboxResponse>();
		waitingOrClosedRequest.mockReturnValueOnce(pending.promise);
		const store = useInboxStore();
		const refresh = store.refreshListAndSummary();
		store.reset();
		pending.resolve(page());
		await refresh;
		expect(store.openCount).toBeNull();
		expect(store.closedCount).toBeNull();
	});

	it('restarts from the first page and exposes a failed reload', async () => {
		const pending = createDeferredPromise<ListInboxResponse>();
		const request = vi
			.fn()
			.mockResolvedValueOnce(page([result('first')]))
			.mockReturnValueOnce(pending.promise);
		const slice = createInboxListSlice(request, vi.fn());
		await slice.fetchList();
		const refresh = slice.fetchList();
		expect(slice.items).toEqual([]);
		pending.reject(new Error('temporarily unavailable'));
		await refresh;
		expect(slice.items).toEqual([]);
		expect(slice.error).toBeInstanceOf(Error);
	});

	it('ignores an old load-more response after refreshing from the first page', async () => {
		const pending = createDeferredPromise<ListInboxResponse>();
		const request = vi
			.fn()
			.mockResolvedValueOnce(page([result('first')], { hasMore: true, nextCursor: 'page-2' }))
			.mockReturnValueOnce(pending.promise)
			.mockResolvedValueOnce(page([result('newest')]));
		const slice = createInboxListSlice(request, vi.fn());
		await slice.fetchList();
		const loadMore = slice.loadMore();
		await slice.fetchList();
		pending.resolve(page([result('older')]));
		await loadMore;
		expect(slice.items.map((item) => item.id)).toEqual(['newest']);
		expect(slice.loadingMore).toBe(false);
	});

	it('continues a partial cursor chain and retries a failed page without losing its rows', async () => {
		const partial = { partial: true, failedSources: ['workflow_review' as const] };
		const request = vi
			.fn()
			.mockResolvedValueOnce(
				page([result('first')], { ...partial, hasMore: true, nextCursor: 'partial-page' }),
			)
			.mockRejectedValueOnce(new Error('timeout'))
			.mockResolvedValueOnce(page([result('older')], partial));
		const slice = createInboxListSlice(request, vi.fn());
		await slice.fetchList();
		await slice.loadMore();
		expect(slice.nextCursor).toBe('partial-page');
		expect(slice.items).toHaveLength(1);
		await slice.loadMore();
		expect(request).toHaveBeenLastCalledWith('partial-page');
		expect(slice.items).toHaveLength(2);
		expect(slice.partial).toBe(true);
	});
});

describe('shared Inbox state', () => {
	it('keeps requests for Open and Closed independent', async () => {
		const open = createDeferredPromise<ListInboxResponse>();
		waitingOrClosedRequest.mockImplementation(async (_context, query) =>
			query.state === 'open' ? await open.promise : page([result('closed')]),
		);
		const store = useInboxStore();
		const request = store.refreshListAndSummary();
		await store.setActiveTab('closed');
		open.resolve(page([result('open')]));
		await request;
		expect(store.activeTab).toBe('closed');
		expect(store.lists.closed.items[0].id).toBe('closed');
		expect(store.lists.waiting.items[0].id).toBe('open');
	});

	it('treats a failed count as unknown while the list remains usable', async () => {
		waitingOrClosedRequest.mockResolvedValue(page([result('first')]));
		vi.mocked(api.fetchInboxSummary).mockResolvedValue({
			counts: null,
			partial: true,
			failedSources: ['workflow_review'],
			disabledSources: [],
		});
		const store = useInboxStore();
		await store.refreshListAndSummary();
		expect(store.lists.waiting.items).toHaveLength(1);
		expect(store.openCount).toBeNull();
	});

	it('clears disabled-source rows from both tabs even when all reads fail', async () => {
		const store = useInboxStore();
		store.lists.waiting.items = [result('open')];
		store.lists.closed.items = [result('closed')];
		waitingOrClosedRequest.mockRejectedValue(
			new ResponseError('unavailable', {
				httpStatusCode: 503,
				meta: { disabledSources: ['self_healing_result'], failedSources: ['workflow_review'] },
			}),
		);
		await store.refreshListAndSummary();
		expect(store.lists.waiting.items).toEqual([]);
		expect(store.lists.closed.items).toEqual([]);
		expect(store.disabledSources).toEqual(['self_healing_result']);
	});
});

it('allows a source to recover on a fresh page without a settings reload', async () => {
	const store = useInboxStore();
	waitingOrClosedRequest
		.mockResolvedValueOnce(page([], { disabledSources: ['self_healing_result'] }))
		.mockResolvedValueOnce(page([result('recovered')]));
	await store.refreshListAndSummary();
	expect(store.disabledSources).toContain('self_healing_result');
	await store.refreshListAndSummary();
	expect(store.disabledSources).not.toContain('self_healing_result');
	expect(store.lists.waiting.items[0].id).toBe('recovered');
});

it('allows a source first seen on a later page when settings were stale', async () => {
	useSettingsStore().settings.inbox = {
		enabled: true,
		availableTypes: ['self_healing_result'],
		failedTypes: [],
	};
	const review: InboxItem = {
		type: 'workflow_review',
		id: 'review',
		projectId: 'project',
		title: 'Review',
		workflowName: 'Workflow',
		requester: null,
		authors: [],
		reviewers: [],
		state: 'open',
		decision: 'pending',
		workflowVersionId: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	};
	waitingOrClosedRequest
		.mockResolvedValueOnce(page([result('newer')], { hasMore: true, nextCursor: 'next' }))
		.mockResolvedValueOnce(page([review]));
	const store = useInboxStore();
	await store.refreshListAndSummary();
	expect(store.disabledSources).toContain('workflow_review');
	await store.lists.waiting.loadMore();
	expect(store.disabledSources).not.toContain('workflow_review');
	expect(store.lists.waiting.items.at(-1)?.id).toBe('review');
});

it('starts a new cursor chain to recover a failed source after paging', async () => {
	const partial = { partial: true, failedSources: ['workflow_review' as const] };
	const request = vi
		.fn()
		.mockResolvedValueOnce(
			page([result('first')], { ...partial, hasMore: true, nextCursor: 'partial-second' }),
		)
		.mockResolvedValueOnce(
			page([result('older')], { ...partial, hasMore: true, nextCursor: 'partial-third' }),
		)
		.mockRejectedValueOnce(new Error('timeout'))
		.mockResolvedValueOnce(
			page([result('recovered')], { hasMore: true, nextCursor: 'complete-second' }),
		);
	const slice = createInboxListSlice(request, vi.fn());
	await slice.fetchList();
	await slice.loadMore();
	await slice.fetchList();
	expect(slice.items).toEqual([]);
	expect(slice.nextCursor).toBeNull();
	await slice.fetchList();
	expect(request).toHaveBeenLastCalledWith();
	expect(slice.items.map((item) => item.id)).toEqual(['recovered']);
	expect(slice.nextCursor).toBe('complete-second');
	expect(slice.partial).toBe(false);
});

it('continues healthy-source pagination when a summary disables another source', async () => {
	waitingOrClosedRequest
		.mockResolvedValueOnce(page([result('first')], { hasMore: true, nextCursor: 'second' }))
		.mockResolvedValueOnce(page([result('older')], { hasMore: true, nextCursor: 'third' }))
		.mockResolvedValueOnce(page([result('oldest')]));
	const store = useInboxStore();
	await store.refreshListAndSummary();
	await store.lists.waiting.loadMore();
	vi.mocked(api.fetchInboxSummary).mockResolvedValue({
		counts: { open: 3, closed: 0 },
		partial: false,
		failedSources: [],
		disabledSources: ['workflow_review'],
	});
	await store.fetchSummary();
	expect(store.lists.waiting.items.map((item) => item.id)).toEqual(['first', 'older']);
	expect(store.lists.waiting.nextCursor).toBe('third');
	await store.lists.waiting.loadMore();
	expect(waitingOrClosedRequest).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({ cursor: 'third' }),
	);
	expect(store.lists.waiting.items.map((item) => item.id)).toEqual(['first', 'older', 'oldest']);
});

it('requests the two Open categories, then Closed without a category and with new counts', async () => {
	const store = useInboxStore();
	await store.refreshListAndSummary();
	expect(api.fetchInbox).toHaveBeenCalledWith(expect.anything(), {
		state: 'open',
		category: 'waiting',
		limit: 15,
		cursor: undefined,
	});
	expect(api.fetchInbox).toHaveBeenCalledWith(expect.anything(), {
		state: 'open',
		category: 'authored',
		limit: 15,
		cursor: undefined,
	});
	// Another user closes a review before the tab switch.
	vi.mocked(api.fetchInboxSummary).mockResolvedValue(summary(1, 2));
	await store.setActiveTab('closed');
	expect(api.fetchInbox).toHaveBeenLastCalledWith(expect.anything(), {
		state: 'closed',
		category: undefined,
		limit: 15,
		cursor: undefined,
	});
	expect(store.openCount).toBe(1);
	expect(store.closedCount).toBe(2);
});

it('keeps each Open group cursor independent, also after a failed page', async () => {
	waitingOrClosedRequest.mockResolvedValueOnce(
		page([result('waiting')], { hasMore: true, nextCursor: 'waiting-2' }),
	);
	authoredRequest
		.mockResolvedValueOnce(
			page([reviewItem('authored')], { hasMore: true, nextCursor: 'authored-2' }),
		)
		.mockRejectedValueOnce(new Error('timeout'))
		.mockResolvedValueOnce(page([reviewItem('older')]));
	const store = useInboxStore();
	await store.refreshListAndSummary();
	await store.lists.authored.loadMore();
	expect(store.lists.waiting.error).toBeNull();
	expect(store.lists.waiting.nextCursor).toBe('waiting-2');
	expect(store.lists.authored.nextCursor).toBe('authored-2');
	await store.lists.authored.loadMore();
	expect(authoredRequest).toHaveBeenLastCalledWith(
		expect.anything(),
		expect.objectContaining({ category: 'authored', cursor: 'authored-2' }),
	);
	expect(waitingOrClosedRequest).toHaveBeenCalledOnce();
	expect(store.lists.authored.items.map((item) => item.id)).toEqual(['authored', 'older']);
});

it('requires both groups to be successfully empty before showing the Open empty state', async () => {
	const store = useInboxStore();
	expect(store.isEmpty).toBe(false);
	authoredRequest.mockRejectedValueOnce(new Error('timeout'));
	await store.refreshListAndSummary();
	expect(store.lists.waiting.hasLoaded).toBe(true);
	expect(store.initialLoadFailed).toBe(true);
	expect(store.isEmpty).toBe(false);
	authoredRequest.mockResolvedValueOnce(
		page([], { partial: true, failedSources: ['workflow_review'] }),
	);
	await store.lists.authored.fetchList();
	expect(store.partial).toBe(true);
	expect(store.isEmpty).toBe(false);
	await store.lists.authored.fetchList();
	expect(store.isEmpty).toBe(true);
});

it('does not infer Assistant availability from the Authored response', async () => {
	useSettingsStore().settings.inbox = {
		enabled: true,
		availableTypes: ['workflow_review'],
		failedTypes: [],
	};
	const authored = createDeferredPromise<ListInboxResponse>();
	waitingOrClosedRequest.mockResolvedValueOnce(page([result('assistant')]));
	authoredRequest.mockReturnValueOnce(authored.promise);
	const store = useInboxStore();
	const refresh = store.refreshListAndSummary();
	await vi.waitFor(() => expect(store.disabledSources).not.toContain('self_healing_result'));
	authored.resolve(page());
	await refresh;
	expect(store.disabledSources).not.toContain('self_healing_result');
	expect(store.lists.waiting.items[0].id).toBe('assistant');
});

function reviewItem(id: string): InboxWorkflowReviewItem {
	return {
		type: 'workflow_review',
		id,
		projectId: 'project',
		title: 'Review',
		workflowName: 'Workflow',
		requester: null,
		authors: [],
		reviewers: [],
		state: 'open',
		decision: 'pending',
		workflowVersionId: null,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
	};
}

it('updates a review decision without discarding loaded pages', async () => {
	const store = useInboxStore();
	store.lists.waiting.items = [reviewItem('first'), reviewItem('older'), result('assistant')];
	store.lists.waiting.nextCursor = 'next-page';
	store.reconcileItemChange({
		type: 'workflow_review',
		id: 'older',
		state: 'open',
		decision: 'changes_requested',
		updatedAt: '2026-01-02T00:00:00.000Z',
	});
	expect(store.lists.waiting.items).toHaveLength(3);
	expect(store.lists.waiting.items[1]).toMatchObject({ decision: 'changes_requested' });
	expect(store.lists.waiting.nextCursor).toBe('next-page');
	expect(api.fetchInbox).not.toHaveBeenCalled();
});

it('removes an approved review from Open and ends at the server counts', async () => {
	const store = useInboxStore();
	store.openCount = 4;
	store.closedCount = 7;
	store.lists.waiting.items = [reviewItem('review'), result('review')];
	// This count read starts before the approval and ends after it.
	const olderRead = createDeferredPromise<GetInboxSummaryResponse>();
	vi.mocked(api.fetchInboxSummary)
		.mockReturnValueOnce(olderRead.promise)
		.mockResolvedValueOnce(summary(1, 2));
	const older = store.fetchSummary();
	store.reconcileItemChange({
		type: 'workflow_review',
		id: 'review',
		state: 'closed',
		decision: 'approved',
	});
	expect(store.lists.waiting.items).toEqual([result('review')]);
	olderRead.resolve(summary(2, 1));
	await older;
	await vi.waitFor(() => {
		expect(store.openCount).toBe(1);
		expect(store.closedCount).toBe(2);
	});
});

describe('empty state kind', () => {
	function setAvailableTypes(availableTypes: InboxSourceType[]) {
		useSettingsStore().settings.inbox = { enabled: true, availableTypes, failedTypes: [] };
	}

	it.each([
		[['workflow_review'], 'reviews'],
		[['workflow_review', 'self_healing_result'], 'reviewsAndSelfHealing'],
		[['promotion_review', 'self_healing_result'], 'reviewsAndSelfHealing'],
	] as const)('uses review copy when a review source is available: %j', async (types, kind) => {
		setAvailableTypes([...types]);
		vi.mocked(selfHealingApi.fetchSelfHealingStatus).mockResolvedValue({
			enabled: true,
			isReviewer: false,
			setupProjectId: 'personal',
		});
		const store = useInboxStore();
		store.reset();
		await store.refreshListAndSummary();

		expect(store.emptyKind).toBe(kind);
	});

	it.each([
		[{ enabled: true, isReviewer: false, setupProjectId: 'personal' }, 'selfHealingSetup'],
		[{ enabled: true, isReviewer: true, setupProjectId: 'personal' }, 'selfHealing'],
		[{ enabled: true, isReviewer: false, setupProjectId: null }, 'selfHealing'],
		[{ enabled: false, isReviewer: false, setupProjectId: null }, 'reviews'],
		[{ enabled: false, isReviewer: true, setupProjectId: null }, 'reviews'],
	] as const)('picks the empty state for status %j', async (status, kind) => {
		setAvailableTypes(['self_healing_result']);
		vi.mocked(selfHealingApi.fetchSelfHealingStatus).mockResolvedValue(status);
		const store = useInboxStore();
		store.reset();
		await store.refreshListAndSummary();

		expect(selfHealingApi.fetchSelfHealingStatus).toHaveBeenCalledTimes(1);
		expect(store.emptyKind).toBe(kind);
	});

	it('shows no setup prompt when the status request fails', async () => {
		setAvailableTypes(['self_healing_result']);
		vi.mocked(selfHealingApi.fetchSelfHealingStatus).mockRejectedValue(new Error('offline'));
		const store = useInboxStore();
		store.reset();
		await store.refreshListAndSummary();

		expect(store.emptyKind).toBe('selfHealing');
	});

	it.each([[['workflow_review']], [['workflow_review', 'self_healing_result']]] as const)(
		'does not request the status when the empty state does not use it: %j',
		async (types) => {
			setAvailableTypes([...types]);
			const store = useInboxStore();
			store.reset();
			await store.refreshListAndSummary();

			expect(selfHealingApi.fetchSelfHealingStatus).not.toHaveBeenCalled();
			expect(store.emptyKindPending).toBe(false);
		},
	);

	it('shows the setup prompt on the Open tab only', async () => {
		setAvailableTypes(['self_healing_result']);
		vi.mocked(selfHealingApi.fetchSelfHealingStatus).mockResolvedValue({
			enabled: true,
			isReviewer: false,
			setupProjectId: 'personal',
		});
		const store = useInboxStore();
		store.reset();
		await store.refreshListAndSummary();
		store.activeTab = 'closed';

		expect(store.emptyKind).toBe('selfHealing');
	});

	it.each(['succeeds', 'fails'] as const)(
		'is pending until the status request %s',
		async (outcome) => {
			setAvailableTypes(['self_healing_result']);
			const status = createDeferredPromise<SelfHealingStatusDto>();
			vi.mocked(selfHealingApi.fetchSelfHealingStatus).mockReturnValue(status.promise);
			const store = useInboxStore();
			store.reset();
			const refresh = store.refreshListAndSummary();
			await vi.waitFor(() => expect(store.isEmpty).toBe(true));

			expect(store.emptyKindPending).toBe(true);
			if (outcome === 'succeeds')
				status.resolve({ enabled: true, isReviewer: false, setupProjectId: 'personal' });
			else status.reject(new Error('offline'));
			await refresh;
			expect(store.emptyKindPending).toBe(false);
		},
	);
});
