import type { McpServerEventOccurrenceResponse } from '@n8n/api-types';
import { effectScope } from 'vue';

import {
	EVENT_HIGHLIGHT_MS,
	EVENTS_REFRESH_INTERVAL_MS,
	useMcpServerEventsFeed,
} from './useMcpServerEventsFeed';

const api = vi.hoisted(() => ({
	listMcpServerEvents: vi.fn(),
	listMcpServerEventOccurrences: vi.fn(),
	listMcpServerEventSubscriptions: vi.fn(),
}));
vi.mock('../mcp-servers.api', () => api);

const toast = vi.hoisted(() => ({ showError: vi.fn(), showMessage: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => toast }));
vi.mock('@n8n/stores/useRootStore', () => ({ useRootStore: () => ({ restApiContext: {} }) }));

const PROJECT_ID = 'project-1';
const SERVER_ID = '0190a8d6-4a2e-7000-8000-000000000001';

function occurrence(id: number): McpServerEventOccurrenceResponse {
	return {
		id,
		eventTypeId: null,
		name: 'incident.opened',
		eventId: `event-${id}`,
		data: { severity: 'critical' },
		recipients: null,
		source: 'workflow',
		workflowId: 'wf-1',
		workflowName: 'Incident intake',
		executionId: '1042',
		deliveryCount: 1,
		createdAt: '2026-12-16T10:00:00.000Z',
	};
}

/** The query of the last request for the event log. */
function lastQuery() {
	const calls = api.listMcpServerEventOccurrences.mock.calls;
	return calls[calls.length - 1][3] as Record<string, unknown>;
}

async function setup() {
	const scope = effectScope();
	const feed = scope.run(() => useMcpServerEventsFeed(PROJECT_ID, SERVER_ID))!;
	onTestFinished(() => scope.stop());
	await vi.advanceTimersByTimeAsync(0);
	return { feed, scope };
}

describe('useMcpServerEventsFeed', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.clearAllMocks();
		api.listMcpServerEvents.mockResolvedValue([{ name: 'incident.opened' }]);
		api.listMcpServerEventSubscriptions.mockResolvedValue([]);
		api.listMcpServerEventOccurrences.mockResolvedValue({ items: [occurrence(1)], total: 1 });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('loads the subscriptions, the event log, and the event names at the start', async () => {
		const { feed } = await setup();

		expect(feed.subscriptions.value).toEqual([]);
		expect(feed.occurrences.value?.items).toHaveLength(1);
		expect(feed.eventNames.value).toEqual(['incident.opened']);
		expect(lastQuery()).toEqual({ name: undefined, limit: 25, offset: 0 });
	});

	it('reads both parts again at each interval, and highlights a new occurrence for a moment', async () => {
		const { feed } = await setup();
		expect(feed.highlightedIds.value.size).toBe(0);

		api.listMcpServerEventOccurrences.mockResolvedValue({
			items: [occurrence(2), occurrence(1)],
			total: 2,
		});
		await vi.advanceTimersByTimeAsync(EVENTS_REFRESH_INTERVAL_MS);

		expect(api.listMcpServerEventSubscriptions).toHaveBeenCalledTimes(2);
		expect(api.listMcpServerEventOccurrences).toHaveBeenCalledTimes(2);
		expect([...feed.highlightedIds.value]).toEqual([2]);
		// A refresh on the timer shows no loading state.
		expect(feed.loading.value).toBe(false);

		await vi.advanceTimersByTimeAsync(EVENT_HIGHLIGHT_MS);
		expect(feed.highlightedIds.value.size).toBe(0);
	});

	it('keeps the event log as it is while auto refresh is off, and still reads the subscriptions', async () => {
		const { feed } = await setup();
		feed.autoRefresh.value = false;

		await vi.advanceTimersByTimeAsync(EVENTS_REFRESH_INTERVAL_MS * 2);

		expect(api.listMcpServerEventOccurrences).toHaveBeenCalledTimes(1);
		expect(api.listMcpServerEventSubscriptions).toHaveBeenCalledTimes(3);
	});

	it('sends the event name and the page, and highlights no row after such a change', async () => {
		const { feed } = await setup();

		feed.setEventName('incident.opened');
		await vi.advanceTimersByTimeAsync(0);
		expect(lastQuery()).toEqual({ name: 'incident.opened', limit: 25, offset: 0 });

		api.listMcpServerEventOccurrences.mockResolvedValue({ items: [occurrence(9)], total: 60 });
		feed.setPage(1, 25);
		await vi.advanceTimersByTimeAsync(0);
		expect(lastQuery()).toEqual({ name: 'incident.opened', limit: 25, offset: 25 });
		expect(feed.highlightedIds.value.size).toBe(0);

		feed.setPage(1, 50);
		await vi.advanceTimersByTimeAsync(0);
		expect(feed.page.value).toBe(0);
		expect(lastQuery()).toEqual({ name: 'incident.opened', limit: 50, offset: 0 });
	});

	it('shows an error for a failed first load, and no error for a failed refresh', async () => {
		api.listMcpServerEventOccurrences.mockRejectedValue(new Error('Not available'));
		api.listMcpServerEventSubscriptions.mockRejectedValue(new Error('Not available'));
		const { feed } = await setup();

		expect(feed.loadFailed.value).toBe(true);
		expect(feed.subscriptionsLoadFailed.value).toBe(true);
		expect(toast.showError).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(EVENTS_REFRESH_INTERVAL_MS);
		expect(toast.showError).toHaveBeenCalledTimes(1);
	});

	it('stops the timer when its scope ends', async () => {
		const { scope } = await setup();
		scope.stop();

		await vi.advanceTimersByTimeAsync(EVENTS_REFRESH_INTERVAL_MS * 3);

		expect(api.listMcpServerEventSubscriptions).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});
