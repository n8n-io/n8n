/**
 * The model rows of the Quality tab, from the real comparisons of one agent. A row is a model that
 * the builder tried: one comparison of the model that the agent runs now against that model, on the
 * examples (the gold cases). The composable starts, watches and removes these comparisons.
 *
 * Each row keeps its own scope, because each row has its own run tile and its own polling.
 *
 * A scheduled check is one comparison with all the tried models. While it runs, the Quality tab shows
 * it as the check, and the rows keep the results of before. The list is read again every 30 seconds,
 * so a check that starts while the tab is open shows up.
 */
import type { ModelComparisonReport } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { useUsersStore } from '@n8n/stores/users.store';
import {
	computed,
	effectScope,
	onScopeDispose,
	ref,
	shallowRef,
	watch,
	type EffectScope,
} from 'vue';

import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import { useAgentSessionsStore } from '@/features/agents/agentSessions.store';
import { useAgentModelCredentials } from '@/features/agents/composables/useAgentModelCredentials';
import { useAgentsModelComparisonFlag } from '@/features/agents/composables/useAgentsModelComparisonFlag';
import { useComparisonPolling } from '@/features/agents/composables/useComparisonPolling';
import { useComparisonRunTiles } from '@/features/agents/composables/useComparisonRunTiles';
import { useModelCatalog } from '@/features/agents/composables/useModelCatalog';
import { COMPARISON_REPEATS } from '@/features/agents/constants';
import type { AgentModelProvider } from '@/features/agents/model-providers';
import {
	numbersOf,
	parseModelKey,
	pickTriedComparisons,
	rowTile,
	tryKeyFor,
	tryModelsByProvider,
	type RowTile,
} from '@/features/agents/utils/quality-models';
import type { ModelNumbers } from '@/features/agents/utils/quality-landing';

/** A model that the builder tried, with what its comparison says so far. */
export interface TriedModel {
	modelKey: string;
	/** `provider/model`, without the credential. */
	model: string;
	comparisonId: string;
	status: ModelComparisonReport['status'] | undefined;
	/** Why the comparison did not finish, when the server says. */
	error: string | null;
	/** The numbers of the model. `null` until the comparison ends with a result. */
	numbers: ModelNumbers | null;
	/** The numbers of the model of now in the same comparison, for the change of this row. */
	baselineNumbers: ModelNumbers | null;
	tile: RowTile;
	/** The comparison is over and its examples ran. */
	hasResult: boolean;
	/** A scheduled check backs the rows of all its models, so one row cannot remove it. */
	removable: boolean;
}

interface Entry {
	comparisonId: string;
	modelKey: string;
	scope: EffectScope;
	tile: () => RowTile;
	/** The report is polled. The poll ends when the report is over. */
	polling: () => boolean;
}

/** How often the list of comparisons is read again, so a check that starts shows up. */
export const LIST_POLL_INTERVAL_MS = 30_000;

const isOver = (status: string | undefined) =>
	status === 'completed' || status === 'failed' || status === 'cancelled';

export function useQualityModels(options: {
	projectId: () => string;
	agentId: () => string;
	/** `provider/model@credentialId` of the model that the agent runs now. */
	currentModelKey: () => string | undefined;
}) {
	const i18n = useI18n();
	const toast = useToast();
	const usersStore = useUsersStore();
	const comparisonsStore = useAgentComparisonsStore();
	const goldCasesStore = useAgentGoldCasesStore();
	const sessionsStore = useAgentSessionsStore();
	const comparisonFlag = useAgentsModelComparisonFlag();

	const { getModelsForPicker, ensureLoaded, isLoading: catalogLoading } = useModelCatalog();
	const { credentialsByProvider, selectCredential } = useAgentModelCredentials(
		usersStore.currentUserId ?? 'anonymous',
		options.projectId,
	);

	const entries = shallowRef<Map<string, Entry>>(new Map());
	const starting = ref(false);
	const loaded = ref(false);
	/** The newest call of `refresh`. An older call that ends later must not make the rows. */
	let refreshToken = 0;
	let disposed = false;

	const exampleCount = computed(() => goldCasesStore.goldCases.length);

	function disposeEntry(entry: Entry) {
		entry.scope.stop();
	}

	/** The loads in flight. The rows of one scheduled check share its comparison, so they share one load. */
	const loading = new Map<string, Promise<ModelComparisonReport>>();

	/**
	 * Loads a report once. A report that is over does not change, so it is not loaded again, unless the
	 * list is newer than it (a replay).
	 */
	async function loadReport(
		projectId: string,
		agentId: string,
		comparisonId: string,
	): Promise<{ status: string }> {
		const known = comparisonsStore.reports[comparisonId];
		const summary = comparisonsStore.summaries.find(({ id }) => id === comparisonId);
		// The list is newer: the comparison runs again, or it ended in another state than the report says.
		const listIsNewer =
			summary !== undefined && (!isOver(summary.status) || summary.status !== known?.status);
		if (known && isOver(known.status) && !listIsNewer) return known;
		let pending = loading.get(comparisonId);
		if (!pending) {
			pending = comparisonsStore
				.load(projectId, agentId, comparisonId)
				.finally(() => loading.delete(comparisonId));
			loading.set(comparisonId, pending);
		}
		return await pending;
	}

	/** The run tile of one comparison, for the lines of `modelKeys`, polled until it is over. */
	function createEntry(modelKey: string, comparisonId: string, modelKeys = [modelKey]): Entry {
		const projectId = options.projectId();
		const agentId = options.agentId();
		const scope = effectScope(true);
		const tile = scope.run(() => {
			const report = computed(() => comparisonsStore.reports[comparisonId]);
			const { tiles } = useComparisonRunTiles(
				report,
				async (sessionId) => await sessionsStore.getThreadDetail(projectId, agentId, sessionId),
				ref(modelKeys),
			);
			// The first fetch loads the report. The polling goes on until the comparison is over.
			const poll = useComparisonPolling(
				async () => await loadReport(projectId, agentId, comparisonId),
			);
			poll.start();
			return { tile: computed(() => rowTile(tiles.value)), polling: poll.polling };
		});
		if (!tile) throw new Error('The scope of a model row did not start.');
		return {
			comparisonId,
			modelKey,
			scope,
			tile: () => tile.tile.value,
			polling: () => tile.polling.value,
		};
	}

	/**
	 * A row whose poll ended while its comparison runs again, or whose report is older than the list.
	 * A replay of a finished check does that: the row polls again to take the replay and its end.
	 */
	function isStaleEntry(entry: Entry, summary: { id: string; status: string }): boolean {
		if (entry.polling()) return false;
		const report = comparisonsStore.reports[summary.id];
		return !isOver(summary.status) || report?.status !== summary.status;
	}

	/** Makes the rows of the comparisons of the agent, and drops the rows that no comparison backs. */
	/** A silent refresh (the background poll) shows no toast: a failure would show one on each tick. */
	async function refresh({ silent = false }: { silent?: boolean } = {}) {
		const token = ++refreshToken;
		const isStale = () => disposed || token !== refreshToken;
		try {
			await comparisonsStore.list(options.projectId(), options.agentId());
		} catch (error) {
			if (!silent && !isStale()) {
				toast.showError(error, i18n.baseText('agentQuality.models.loadError'));
			}
			return;
		} finally {
			if (!isStale()) loaded.value = true;
		}
		if (isStale()) return;
		const wanted = pickTriedComparisons(comparisonsStore.summaries, options.currentModelKey());
		const next = new Map<string, Entry>();
		for (const { summary, modelKey } of wanted) {
			const existing = entries.value.get(modelKey);
			if (existing?.comparisonId === summary.id && !isStaleEntry(existing, summary)) {
				next.set(modelKey, existing);
				continue;
			}
			if (existing) disposeEntry(existing);
			next.set(modelKey, createEntry(modelKey, summary.id));
		}
		for (const [modelKey, entry] of entries.value) {
			if (!next.has(modelKey)) disposeEntry(entry);
		}
		entries.value = next;
		refreshCheck();
	}

	// ---- scheduled checks ----

	const check = shallowRef<Entry | null>(null);

	/**
	 * The newest comparison, when it is a scheduled check that has not ended. A replay of a scheduled
	 * check is a request of the user, not a new check: its rows stay.
	 */
	const runningCheck = computed(() => {
		const [newest] = [...comparisonsStore.summaries].sort((a, b) =>
			b.createdAt.localeCompare(a.createdAt),
		);
		return newest?.trigger === 'schedule' && !newest.replaying && !isOver(newest.status)
			? newest
			: undefined;
	});

	const isChecking = computed(() => runningCheck.value !== undefined);

	function refreshCheck() {
		const running = runningCheck.value;
		if (check.value?.comparisonId === running?.id) return;
		if (check.value) disposeEntry(check.value);
		check.value = running
			? createEntry(running.modelKeys[0] ?? '', running.id, running.modelKeys)
			: null;
	}

	const checkRun = computed<RowTile | undefined>(() => check.value?.tile());

	// The check polls its report. When the report says it is over, the rows take its results now, not
	// at the next read of the list.
	watch(
		() => (check.value ? comparisonsStore.reports[check.value.comparisonId]?.status : undefined),
		(status) => {
			if (isOver(status)) void refresh({ silent: true });
		},
	);

	let listPoll: ReturnType<typeof setInterval> | undefined;
	function startListPoll() {
		listPoll ??= setInterval(() => {
			void refresh({ silent: true });
		}, LIST_POLL_INTERVAL_MS);
	}

	/** The rows in the order that the builder added them: the oldest first. */
	const tried = computed<TriedModel[]>(() =>
		[...entries.value.values()].reverse().map((entry) => {
			const report = comparisonsStore.reports[entry.comparisonId];
			const candidate = report?.models.find((model) => model.modelKey === entry.modelKey);
			const baseline = report?.models.find((model) => model.isBaseline);
			const numbers = candidate ? numbersOf(candidate) : null;
			const status = report?.status;
			return {
				modelKey: entry.modelKey,
				model: candidate?.model ?? parseModelKey(entry.modelKey)?.model ?? entry.modelKey,
				comparisonId: entry.comparisonId,
				status,
				error: report?.error ?? null,
				numbers,
				baselineNumbers: baseline ? numbersOf(baseline) : null,
				tile: entry.tile(),
				hasResult: status === 'completed' && numbers !== null,
				removable: !isScheduled(entry.comparisonId),
			};
		}),
	);

	/**
	 * The model of now, from the baseline of the newest comparison that has a result. When no run of
	 * that baseline was graded, the goals come from the newest one that has a rate. The cost and the
	 * time stay those of the newest, because the rows are compared with them.
	 */
	const nowNumbers = computed<ModelNumbers | null>(() => {
		const baselines = [...tried.value]
			.reverse()
			.flatMap((row) => (row.hasResult && row.baselineNumbers ? [row.baselineNumbers] : []));
		const newest = baselines.at(0);
		if (!newest) return null;
		const { reached, total } = baselines.find((numbers) => numbers.total > 0) ?? newest;
		return { ...newest, reached, total };
	});

	/** The models that the picker offers: those with a credential that have no row and are not now. */
	const tryModels = computed(() => {
		const current = options.currentModelKey();
		return tryModelsByProvider(
			getModelsForPicker(credentialsByProvider.value),
			credentialsByProvider.value,
			new Set([...tried.value.map(({ modelKey }) => modelKey), ...(current ? [current] : [])]),
		);
	});

	async function tryModel(modelKey: string) {
		const ref = parseModelKey(modelKey);
		if (!ref || starting.value) return;
		starting.value = true;
		try {
			await comparisonsStore.start(options.projectId(), options.agentId(), {
				models: [ref],
				repeats: COMPARISON_REPEATS.min,
			});
			await refresh();
		} catch (error) {
			toast.showError(error, i18n.baseText('agentQuality.models.startError'));
		} finally {
			starting.value = false;
		}
	}

	/** Tries the model that the builder picked, with the credential that its provider has. */
	async function tryPicked(provider: AgentModelProvider, model: string) {
		const key = tryKeyFor(provider, model, credentialsByProvider.value);
		if (!key) {
			toast.showError(new Error(i18n.baseText('credentials.noResults')), i18n.baseText('error'));
			return;
		}
		await tryModel(key);
	}

	function isScheduled(comparisonId: string) {
		return comparisonsStore.summaries.find(({ id }) => id === comparisonId)?.trigger === 'schedule';
	}

	async function remove(modelKey: string) {
		const entry = entries.value.get(modelKey);
		if (!entry || isScheduled(entry.comparisonId)) return;
		const report = comparisonsStore.reports[entry.comparisonId];
		try {
			if (!isOver(report?.status)) {
				await comparisonsStore.cancel(options.projectId(), options.agentId(), entry.comparisonId);
			}
			await comparisonsStore.remove(options.projectId(), options.agentId(), entry.comparisonId);
		} catch (error) {
			toast.showError(error, i18n.baseText('agentQuality.models.removeError'));
		}
		await refresh();
	}

	watch(
		[options.projectId, options.agentId],
		async ([projectId, agentId]) => {
			if (!projectId || !agentId) return;
			void ensureLoaded(projectId);
			try {
				await goldCasesStore.load(projectId, agentId);
			} catch (error) {
				toast.showError(error, i18n.baseText('agentSessions.goldCase.loadError.title'));
			}
			await refresh();
			// The tab can close while the loads above run. A poll started then would never stop.
			if (comparisonFlag.value && !disposed) startListPoll();
		},
		{ immediate: true },
	);

	// Only the rows depend on the model of now: the examples stay the same.
	watch(options.currentModelKey, async () => {
		if (!options.projectId() || !options.agentId()) return;
		await refresh();
	});

	onScopeDispose(() => {
		disposed = true;
		for (const entry of entries.value.values()) disposeEntry(entry);
		entries.value = new Map();
		if (check.value) disposeEntry(check.value);
		check.value = null;
		clearInterval(listPoll);
		listPoll = undefined;
	});

	return {
		exampleCount,
		tried,
		nowNumbers,
		tryModels,
		credentialsByProvider,
		selectCredential,
		catalogLoading,
		tryPicked,
		starting,
		loaded,
		tryModel,
		retry: tryModel,
		remove,
		isChecking,
		checkRun,
	};
}
