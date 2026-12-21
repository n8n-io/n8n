import type { AgentAttentionFlag } from '@n8n/api-types';
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useRootStore } from '@n8n/stores/useRootStore';
import {
	defaultAgentSessionFilters,
	listThreads,
	listAttentionFlags,
	dismissAttentionFlags as dismissAttentionFlagsApi,
	getThreadDetail as getThreadDetailApi,
	deleteThread as deleteThreadApi,
	exportThreadToLangSmith as exportThreadToLangSmithApi,
	resumeTaskApproval as resumeTaskApprovalApi,
	type AgentExecutionThread,
	type AgentSessionFilters,
	type ThreadDetail,
} from './composables/useAgentThreadsApi';
import type { AgentChatChannel } from './composables/useAgentApi';
import {
	useAgentThreadTitleUpdates,
	type AgentThreadTitleUpdate,
} from './composables/useAgentThreadTitleUpdates';

const ITEMS_PER_PAGE = 20;
const AUTO_REFRESH_INTERVAL_MS = 5_000;

export const useAgentSessionsStore = defineStore('agentSessions', () => {
	const threads = ref<AgentExecutionThread[]>([]);
	const attentionFlags = ref<AgentAttentionFlag[]>([]);
	let latestAttentionFlagsRequestId = 0;
	let attentionFlagsTarget: string | null = null;
	const previewThreads = ref<AgentExecutionThread[]>([]);
	const previewLoading = ref(false);
	const nextCursor = ref<string | null>(null);
	const loading = ref(false);
	const autoRefresh = ref(true);
	const filters = ref<AgentSessionFilters>(defaultAgentSessionFilters());
	/**
	 * A set of session IDs that every request of the history list keeps to, in addition to the
	 * filters of the user. The gold case filter sets it. It applies only to the agent it was set for.
	 */
	const scope = ref<{ target: string; sessionIds: string[] } | null>(null);

	let refreshTimer: ReturnType<typeof setTimeout> | null = null;
	let currentProjectId: string | null = null;
	let currentAgentId: string | null = null;
	let autoRefreshActive = false;
	let latestRefreshId = 0;
	let latestPreviewRequestId = 0;
	let previewTarget: string | null = null;

	// Tracks the most recently requested project, agent, and filter set. Concurrent
	// `fetchThreads` calls — typically when the user switches agents quickly —
	// would otherwise race, and an older response could overwrite the newer
	// agent's threads.
	function keyFor(projectId: string, agentId: string, value: AgentSessionFilters) {
		return `${projectId}:${agentId}:${JSON.stringify(value)}`;
	}
	let latestKey: string | null = null;

	/**
	 * The filters that a request sends: the filters of the user, intersected with the scope of the
	 * agent. The server applies them, so the cursor and the end of the list are those of the
	 * filtered list.
	 */
	function requestFilters(
		projectId: string,
		agentId: string,
		value: AgentSessionFilters,
	): AgentSessionFilters {
		const active = scope.value;
		if (!active || active.target !== `${projectId}:${agentId}`) return value;
		const allowed = new Set(active.sessionIds);
		const sessionIds = value.sessionIds
			? value.sessionIds.filter((id) => allowed.has(id))
			: active.sessionIds;
		return { ...value, sessionIds };
	}

	async function fetchThreads(
		projectId: string,
		agentId: string,
		options: { filters?: AgentSessionFilters } = {},
	) {
		await Promise.all([
			fetchHistoryThreads(projectId, agentId, options),
			fetchAttentionFlags(projectId, agentId),
			fetchPreviewThreads(projectId, agentId),
		]);
	}

	/** Fetches unreviewed session errors. A failure here must not block the session list. */
	async function fetchAttentionFlags(projectId: string, agentId: string) {
		const target = `${projectId}:${agentId}`;
		if (attentionFlagsTarget !== target) attentionFlags.value = [];
		attentionFlagsTarget = target;
		const requestId = ++latestAttentionFlagsRequestId;
		try {
			const rootStore = useRootStore();
			const flags = await listAttentionFlags(
				rootStore.restApiContext,
				projectId,
				agentId,
				'session-error',
			);
			if (requestId !== latestAttentionFlagsRequestId) return;
			attentionFlags.value = flags;
		} catch {
			/** Keep the last result. Users without agent:update get a 403. The next refresh retries. */
		}
	}

	async function dismissAttentionFlags(
		projectId: string,
		agentId: string,
		flags: AgentAttentionFlag[],
	) {
		if (flags.length === 0) return;
		const rootStore = useRootStore();
		await dismissAttentionFlagsApi(rootStore.restApiContext, projectId, agentId, {
			type: 'session-error',
			flagIds: flags.map(({ id }) => id),
		});
		if (attentionFlagsTarget !== `${projectId}:${agentId}`) return;
		const dismissedIds = new Set(flags.map(({ id }) => id));
		/** Discard an in-flight list response that could still hold the dismissed flags. */
		latestAttentionFlagsRequestId++;
		attentionFlags.value = attentionFlags.value.filter(({ id }) => !dismissedIds.has(id));
	}

	async function fetchPreviewThreads(projectId: string, agentId: string) {
		const target = `${projectId}:${agentId}`;
		if (previewTarget !== target) previewThreads.value = [];
		previewTarget = target;
		const requestId = ++latestPreviewRequestId;
		previewLoading.value = true;
		try {
			const rootStore = useRootStore();
			const page = await listThreads(rootStore.restApiContext, projectId, agentId, {
				limit: ITEMS_PER_PAGE,
				previewOnly: true,
			});
			if (requestId !== latestPreviewRequestId) return;
			previewThreads.value = page.threads;
		} finally {
			if (requestId === latestPreviewRequestId) previewLoading.value = false;
		}
	}

	async function fetchHistoryThreads(
		projectId: string,
		agentId: string,
		options: { filters?: AgentSessionFilters },
	) {
		currentProjectId = projectId;
		currentAgentId = agentId;
		const requestedFilters = requestFilters(projectId, agentId, options.filters ?? filters.value);
		const key = keyFor(projectId, agentId, requestedFilters);
		latestKey = key;
		loading.value = true;
		try {
			const rootStore = useRootStore();
			const page = await listThreads(rootStore.restApiContext, projectId, agentId, {
				limit: ITEMS_PER_PAGE,
				filters: requestedFilters,
			});
			if (latestKey !== key) return;
			threads.value = page.threads;
			nextCursor.value = page.nextCursor;
		} finally {
			if (latestKey === key) loading.value = false;
		}
	}

	/**
	 * Background refresh used by the polling timer and visibility-change
	 * handler. Unlike `fetchThreads` it:
	 *   - Does not flip `loading` (avoids flashing the "Load more" button's
	 *     spinner on every tick).
	 *   - Re-fetches the currently loaded range so filters are re-evaluated
	 *     without collapsing the list back to its first page.
	 */
	async function refreshThreads(projectId: string, agentId: string) {
		if (currentProjectId !== projectId || currentAgentId !== agentId) return;
		await Promise.all([
			refreshHistoryThreads(projectId, agentId),
			fetchAttentionFlags(projectId, agentId),
			fetchPreviewThreads(projectId, agentId).catch(() => {
				// The next refresh retries failed Preview requests.
			}),
		]);
	}

	async function refreshHistoryThreads(projectId: string, agentId: string) {
		const requestedFilters = requestFilters(projectId, agentId, filters.value);
		const key = keyFor(projectId, agentId, requestedFilters);
		if (latestKey !== null && latestKey !== key) return;
		const refreshId = ++latestRefreshId;
		const threadCount = threads.value.length;
		const cursor = nextCursor.value;
		try {
			const rootStore = useRootStore();
			const limit = Math.max(threads.value.length, ITEMS_PER_PAGE);
			let page = await listThreads(rootStore.restApiContext, projectId, agentId, {
				limit,
				filters: requestedFilters,
			});
			if (latestKey !== key || refreshId !== latestRefreshId) return;
			const refreshed = [...page.threads];
			const seen = new Set(refreshed.map(({ id }) => id));
			while (refreshed.length < limit && page.nextCursor) {
				page = await listThreads(rootStore.restApiContext, projectId, agentId, {
					limit: limit - refreshed.length,
					cursor: page.nextCursor,
					filters: requestedFilters,
				});
				if (latestKey !== key || refreshId !== latestRefreshId) return;
				refreshed.push(...page.threads.filter(({ id }) => !seen.has(id)));
				for (const { id } of page.threads) seen.add(id);
			}
			if (loading.value || threads.value.length !== threadCount || nextCursor.value !== cursor)
				return;
			threads.value = refreshed;
			nextCursor.value = page.nextCursor;
		} catch {
			// Swallow refresh errors — the next tick will retry
		}
	}

	async function loadMore(projectId: string, agentId: string) {
		if (!nextCursor.value || loading.value) return;
		const requestedFilters = requestFilters(projectId, agentId, filters.value);
		const key = keyFor(projectId, agentId, requestedFilters);
		// Don't paginate against a stale agent — the cursor belongs to the
		// previous list.
		if (latestKey !== null && latestKey !== key) return;
		loading.value = true;
		try {
			const rootStore = useRootStore();
			const page = await listThreads(rootStore.restApiContext, projectId, agentId, {
				limit: ITEMS_PER_PAGE,
				cursor: nextCursor.value,
				filters: requestedFilters,
			});
			if (latestKey !== key) return;
			// Dedupe by id when appending: the server's cursor can be
			// inclusive of the boundary, returning the last item of the
			// previous page as the first item of the next one. Without this
			// the duplicate flashes in the table until the next refresh tick
			// merges it away.
			const seen = new Set(threads.value.map((t) => t.id));
			const fresh = page.threads.filter((t) => !seen.has(t.id));
			threads.value.push(...fresh);
			nextCursor.value = page.nextCursor;
		} finally {
			if (latestKey === key) loading.value = false;
		}
	}

	async function resumeTaskApproval(
		projectId: string,
		agentId: string,
		threadId: string,
		body: { toolCallId: string; resumeData: unknown },
	): Promise<void> {
		const rootStore = useRootStore();
		await resumeTaskApprovalApi(rootStore.restApiContext, projectId, agentId, threadId, body);
	}

	async function getThreadDetail(
		projectId: string,
		agentId: string,
		threadId: string,
		channel?: AgentChatChannel,
	): Promise<ThreadDetail> {
		const rootStore = useRootStore();
		return await getThreadDetailApi(
			rootStore.restApiContext,
			projectId,
			agentId,
			threadId,
			channel,
		);
	}

	function upsertThread(thread: AgentExecutionThread) {
		const index = threads.value.findIndex(({ id }) => id === thread.id);
		if (index === -1) {
			threads.value.push(thread);
		} else {
			threads.value.splice(index, 1, thread);
		}
		previewThreads.value = previewThreads.value.filter(({ id }) => id !== thread.id);
		if (thread.canContinueInPreview) {
			previewThreads.value.push(thread);
			previewThreads.value.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
		}
	}

	/** Shows a generated title as soon as the server stores it, before the turn ends. */
	function applyGeneratedTitle({
		projectId,
		agentId,
		threadId,
		title,
		emoji,
	}: AgentThreadTitleUpdate) {
		const matches = (thread: AgentExecutionThread) =>
			thread.id === threadId && thread.projectId === projectId && thread.agentId === agentId;
		const retitle = (list: AgentExecutionThread[]) =>
			list.map((thread) =>
				matches(thread) ? { ...thread, title, emoji: emoji ?? thread.emoji } : thread,
			);
		threads.value = retitle(threads.value);
		const knownInPreview = previewThreads.value.some(matches);
		previewThreads.value = retitle(previewThreads.value);
		// A new preview session is not in the list until the turn ends. Load the list
		// again, so the session picker shows the title at once.
		if (!knownInPreview && previewTarget === `${projectId}:${agentId}`) {
			void fetchPreviewThreads(projectId, agentId).catch(() => {
				// The next refresh retries failed Preview requests.
			});
		}
	}

	useAgentThreadTitleUpdates(applyGeneratedTitle);

	async function deleteThread(projectId: string, agentId: string, threadId: string) {
		const rootStore = useRootStore();
		await deleteThreadApi(rootStore.restApiContext, projectId, agentId, threadId);
		if (currentProjectId !== projectId || currentAgentId !== agentId) return;
		threads.value = threads.value.filter((t) => t.id !== threadId);
		previewThreads.value = previewThreads.value.filter((t) => t.id !== threadId);
	}

	async function exportThreadToLangSmith(projectId: string, agentId: string, threadId: string) {
		const rootStore = useRootStore();
		return await exportThreadToLangSmithApi(rootStore.restApiContext, projectId, agentId, threadId);
	}

	async function setFilters(projectId: string, agentId: string, value: AgentSessionFilters) {
		if (JSON.stringify(filters.value) === JSON.stringify(value)) return;
		filters.value = { ...value };
		threads.value = [];
		nextCursor.value = null;
		await fetchThreads(projectId, agentId);
	}

	/**
	 * Keeps the history list to these session IDs, or ends the scope with `null`. The list loads
	 * again from the first page.
	 */
	async function setScope(projectId: string, agentId: string, sessionIds: string[] | null) {
		const next = sessionIds ? { target: `${projectId}:${agentId}`, sessionIds } : null;
		if (JSON.stringify(scope.value) === JSON.stringify(next)) return;
		scope.value = next;
		threads.value = [];
		nextCursor.value = null;
		await fetchHistoryThreads(projectId, agentId, {});
	}

	function scheduleAutoRefresh() {
		if (!autoRefreshActive || !autoRefresh.value || !currentProjectId || !currentAgentId) return;
		refreshTimer = setTimeout(async () => {
			refreshTimer = null;
			if (currentProjectId && currentAgentId && !document.hidden) {
				await refreshThreads(currentProjectId, currentAgentId);
			}
			if (autoRefreshActive) scheduleAutoRefresh();
		}, AUTO_REFRESH_INTERVAL_MS);
	}

	function startAutoRefresh() {
		stopAutoRefresh();
		if (!autoRefresh.value || !currentProjectId || !currentAgentId) return;
		autoRefreshActive = true;
		scheduleAutoRefresh();
	}

	function stopAutoRefresh() {
		autoRefreshActive = false;
		if (refreshTimer) {
			clearTimeout(refreshTimer);
			refreshTimer = null;
		}
	}

	function reset() {
		stopAutoRefresh();
		threads.value = [];
		previewThreads.value = [];
		previewLoading.value = false;
		previewTarget = null;
		attentionFlags.value = [];
		attentionFlagsTarget = null;
		latestAttentionFlagsRequestId++;
		latestPreviewRequestId++;
		nextCursor.value = null;
		loading.value = false;
		currentProjectId = null;
		currentAgentId = null;
		latestKey = null;
		filters.value = defaultAgentSessionFilters();
		scope.value = null;
	}

	return {
		threads,
		attentionFlags,
		dismissAttentionFlags,
		previewThreads,
		previewLoading,
		nextCursor,
		loading,
		autoRefresh,
		filters,
		fetchThreads,
		refreshThreads,
		loadMore,
		getThreadDetail,
		resumeTaskApproval,
		upsertThread,
		applyGeneratedTitle,
		deleteThread,
		exportThreadToLangSmith,
		setFilters,
		setScope,
		startAutoRefresh,
		stopAutoRefresh,
		reset,
	};
});
