import {
	MCP_SERVER_EVENT_OCCURRENCES_DEFAULT_LIMIT,
	type McpServerEventOccurrencesResponse,
	type McpServerEventSubscriptionResponse,
} from '@n8n/api-types';
import { useLatestFetch } from '@n8n/composables/useLatestFetch';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';

import {
	listMcpServerEventOccurrences,
	listMcpServerEvents,
	listMcpServerEventSubscriptions,
} from '../mcp-servers.api';

/** The Events tab is a live feed, so it reads the server again at this interval. */
export const EVENTS_REFRESH_INTERVAL_MS = 3000;

/** How long a new row of the event log keeps its highlight. */
export const EVENT_HIGHLIGHT_MS = 4000;

/** The filter value for "all event types". */
export const ALL_EVENTS = 'all';

/**
 * The live data of the Events tab of a server: the subscriptions that n8n sees now, and the
 * event log. While the page is visible, a timer reads the subscriptions again. The timer reads
 * the event log again only while `autoRefresh` is on.
 */
export function useMcpServerEventsFeed(
	projectId: MaybeRefOrGetter<string>,
	serverId: MaybeRefOrGetter<string>,
) {
	const rootStore = useRootStore();
	const toast = useToast();
	const i18n = useI18n();
	const latestSubscriptionsFetch = useLatestFetch();
	const latestOccurrencesFetch = useLatestFetch();
	const latestNamesFetch = useLatestFetch();

	const subscriptions = ref<McpServerEventSubscriptionResponse[] | null>(null);
	const subscriptionsLoadFailed = ref(false);

	const occurrences = ref<McpServerEventOccurrencesResponse | null>(null);
	const loading = ref(false);
	const loadFailed = ref(false);
	/** The name of the event type that the log shows, or `ALL_EVENTS`. */
	const eventName = ref(ALL_EVENTS);
	/** The names of the event types of the server, for the filter. */
	const eventNames = ref<string[]>([]);
	const page = ref(0);
	const itemsPerPage = ref(MCP_SERVER_EVENT_OCCURRENCES_DEFAULT_LIMIT);
	const autoRefresh = ref(true);
	/** The occurrences that the latest refresh brought. Their rows show a short highlight. */
	const highlightedIds = ref(new Set<number>());

	let refreshTimer: ReturnType<typeof setInterval> | null = null;
	const highlightTimers = new Set<ReturnType<typeof setTimeout>>();
	/** The occurrences of the first page that the tab showed already. `null` before the first load. */
	let knownIds: Set<number> | null = null;
	let subscriptionRequests = 0;
	let occurrenceRequests = 0;

	function forgetKnown() {
		knownIds = null;
		highlightedIds.value = new Set();
	}

	function highlight(ids: number[]) {
		if (ids.length === 0) return;
		highlightedIds.value = new Set([...highlightedIds.value, ...ids]);
		const timer = setTimeout(() => {
			highlightTimers.delete(timer);
			const next = new Set(highlightedIds.value);
			for (const id of ids) next.delete(id);
			highlightedIds.value = next;
		}, EVENT_HIGHLIGHT_MS);
		highlightTimers.add(timer);
	}

	async function loadSubscriptions() {
		const isLatest = latestSubscriptionsFetch.next();
		subscriptionRequests++;
		try {
			const response = await listMcpServerEventSubscriptions(
				rootStore.restApiContext,
				toValue(projectId),
				toValue(serverId),
			);
			if (!isLatest()) return;
			subscriptions.value = response;
			subscriptionsLoadFailed.value = false;
		} catch {
			// The timer tries again, so a failed read shows in the section and not as a toast.
			if (isLatest()) subscriptionsLoadFailed.value = true;
		} finally {
			subscriptionRequests = Math.max(0, subscriptionRequests - 1);
		}
	}

	async function loadOccurrences({ silent = false } = {}) {
		const isLatest = latestOccurrencesFetch.next();
		occurrenceRequests++;
		if (!silent) loading.value = true;
		try {
			const response = await listMcpServerEventOccurrences(
				rootStore.restApiContext,
				toValue(projectId),
				toValue(serverId),
				{
					name: eventName.value === ALL_EVENTS ? undefined : eventName.value,
					limit: itemsPerPage.value,
					offset: page.value * itemsPerPage.value,
				},
			);
			if (!isLatest()) return;
			// Only the first page gets new occurrences at its top, so only there a row can be new.
			if (page.value === 0) {
				const known = knownIds;
				if (known) highlight(response.items.filter(({ id }) => !known.has(id)).map(({ id }) => id));
				knownIds = new Set([...(known ?? []), ...response.items.map(({ id }) => id)]);
			}
			occurrences.value = response;
			loadFailed.value = false;
		} catch (error) {
			if (!isLatest()) return;
			loadFailed.value = true;
			if (!silent) toast.showError(error, i18n.baseText('mcpServers.events.log.loadError'));
		} finally {
			occurrenceRequests = Math.max(0, occurrenceRequests - 1);
			if (isLatest()) loading.value = false;
		}
	}

	async function loadEventNames() {
		const isLatest = latestNamesFetch.next();
		try {
			const events = await listMcpServerEvents(
				rootStore.restApiContext,
				toValue(projectId),
				toValue(serverId),
			);
			if (isLatest()) eventNames.value = events.map(({ name }) => name).sort();
		} catch {
			// The filter is optional: without the names, the log shows all event types.
		}
	}

	/** Reads all of the tab again, for the Refresh button. */
	async function load() {
		void loadEventNames();
		await Promise.all([loadSubscriptions(), loadOccurrences()]);
	}

	function tick() {
		if (document.visibilityState !== 'visible') return;
		if (subscriptionRequests === 0) void loadSubscriptions();
		if (autoRefresh.value && occurrenceRequests === 0) void loadOccurrences({ silent: true });
	}

	function onVisibilityChange() {
		if (document.visibilityState === 'visible') tick();
	}

	function setEventName(name: string) {
		if (name === eventName.value) return;
		eventName.value = name;
		page.value = 0;
		forgetKnown();
		void loadOccurrences();
	}

	function setPage(nextPage: number, nextItemsPerPage: number) {
		const sizeChanged = nextItemsPerPage !== itemsPerPage.value;
		itemsPerPage.value = nextItemsPerPage;
		page.value = sizeChanged ? 0 : nextPage;
		forgetKnown();
		void loadOccurrences();
	}

	function stop() {
		if (refreshTimer !== null) {
			clearInterval(refreshTimer);
			refreshTimer = null;
		}
		for (const timer of highlightTimers) clearTimeout(timer);
		highlightTimers.clear();
		document.removeEventListener('visibilitychange', onVisibilityChange);
	}

	// The builder turns the feed on again: show the occurrences that came in the meantime at once.
	watch(autoRefresh, (enabled) => {
		if (enabled && occurrenceRequests === 0) void loadOccurrences({ silent: true });
	});

	watch(
		[() => toValue(projectId), () => toValue(serverId)],
		() => {
			subscriptions.value = null;
			occurrences.value = null;
			eventNames.value = [];
			eventName.value = ALL_EVENTS;
			page.value = 0;
			forgetKnown();
			void load();
		},
		{ immediate: true },
	);

	refreshTimer = setInterval(tick, EVENTS_REFRESH_INTERVAL_MS);
	document.addEventListener('visibilitychange', onVisibilityChange);
	onScopeDispose(stop);

	return {
		subscriptions,
		subscriptionsLoadFailed,
		occurrences,
		loading,
		loadFailed,
		eventName,
		eventNames,
		page,
		itemsPerPage,
		autoRefresh,
		highlightedIds,
		load,
		setEventName,
		setPage,
	};
}
