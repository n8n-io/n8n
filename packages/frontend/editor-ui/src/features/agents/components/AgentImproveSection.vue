<script setup lang="ts">
/**
 * The Improve tab of an agent, as one table of model rows with the metrics as columns: now, our
 * suggestion when there is one, the models you test, and a last row that adds a model. The selected
 * row grows a second line that sums up the switch, with View details and Apply to draft. In a demo,
 * the selected row also shows one card per example, and a model you add plays its run in its row.
 *
 * The tab shows real data, or a design demo. It never shows the two together, and it never
 * changes from one to the other by itself.
 *
 * Real data: the model comparisons of the agent. The newest completed comparison gives "Now" (its
 * baseline) and the finished rows of "Testing other models" (its candidates). A comparison that
 * runs adds its candidates as rows that still run. A comparison that failed or was cancelled after
 * it keeps its rows, with access to its report. "Try another model" starts a comparison. While the
 * list or a report loads, the tab shows a loading state. When one fails to load, the tab shows an
 * error with Retry. Without comparisons, the tab shows an empty state with "Try another model".
 * View details opens the report of the comparison in the tab, from `?comparison=<id>`. An
 * embedded builder keeps the open report in local state, because it must not change the URL of
 * its host.
 *
 * Design demo: `?improveDemo=suggestion|good|few-examples`, read once when the tab opens. It shows
 * only the fixture data from `utils/improveFixtures.ts`, and it loads no comparisons. A comparison
 * that starts from the demo ends the demo, and the tab shows real data.
 */
import type { ModelAggregate, ModelComparisonSummary } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nEmptyState, N8nLoading2 } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useUIStore } from '@/app/stores/ui.store';
import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import AgentModelComparisonReport from '@/features/agents/components/AgentModelComparisonReport.vue';
import { OPEN_AGENT_PREVIEW_KEY } from '@/features/agents/components/agentBuilderInjectionKeys';
import AgentImproveLanding from '@/features/agents/components/improve/AgentImproveLanding.vue';
import AgentImproveModelPage from '@/features/agents/components/improve/AgentImproveModelPage.vue';
import type {
	AddModelOption,
	ModelTableRow,
} from '@/features/agents/components/improve/AgentImproveModelTable.vue';
import { useImproveDemoRuns } from '@/features/agents/components/improve/useImproveDemoRuns';
import {
	isPermanentError,
	useComparisonPolling,
} from '@/features/agents/composables/useComparisonPolling';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';
import { useModelCatalog } from '@/features/agents/composables/useModelCatalog';
import {
	AGENT_MODEL_COMPARISON_MODAL_KEY,
	COMPARISON_QUERY_PARAM,
} from '@/features/agents/constants';
import type { AgentJsonConfig } from '@/features/agents/types';
import {
	appliedFieldsFor,
	isStillApplied,
	modelChangeFor,
	undoChangeFor,
	type AppliedField,
} from '@/features/agents/utils/improve-apply';
import { FIXTURE_NOW, FIXTURE_SUGGESTION } from '@/features/agents/utils/improveFixtures';
import {
	DEMO_CANDIDATES,
	IMPROVE_EXAMPLES,
	SUGGESTION_RESULTS,
} from '@/features/agents/utils/improveRunSamples';
import {
	aggregateNumbers,
	formatShortDate,
	IMPROVE_DEMO_QUERY_PARAM,
	improveSlotState,
	metricWinners,
	modelCells,
	parseImproveDemo,
	type LandingDelta,
	type ModelCell,
	type ModelNumbers,
} from '@/features/agents/utils/improve-landing';

const props = defineProps<{
	projectId: string;
	agentId: string;
	/** The agent's config, so "Apply to draft" can change its model. */
	config?: AgentJsonConfig | null;
	/** `agent:execute`. A comparison runs the agent, so "Try another model" needs it. */
	canRun: boolean;
	/** `agent:update`. "Apply to draft" changes the agent, so it needs it. */
	canEdit: boolean;
	/** The builder is embedded in another page (artifact mode). Do not read or write the URL. */
	embedded?: boolean;
}>();

const emit = defineEmits<{ 'update:config': [changes: Partial<AgentJsonConfig>] }>();

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const uiStore = useUIStore();
const comparisonsStore = useAgentComparisonsStore();
const { catalog, ensureLoaded } = useModelCatalog();
void ensureLoaded(props.projectId);

const queryString = (key: string) => {
	const value = route.query[key];
	return typeof value === 'string' && value ? value : undefined;
};

/** The design demo that the URL asks for. An embedded builder does not read the URL. */
const demoInUrl = computed(() =>
	props.embedded ? null : parseImproveDemo(route.query[IMPROVE_DEMO_QUERY_PARAM]),
);
/**
 * The design demo that shows. `null` shows real data. It follows the URL, also on back and
 * forward. A real comparison ends it at once, before the URL drops the demo.
 */
const demo = ref(demoInUrl.value);

/** The section is gone. A late callback must not start work for it. */
let disposed = false;
onBeforeUnmount(() => {
	disposed = true;
});

// ---------------------------------------------------------------------------
// The open report
// ---------------------------------------------------------------------------

/** The open report while the builder is embedded. */
const localComparisonId = ref<string | null>(null);

const openComparisonId = computed(() => {
	if (props.embedded) return localComparisonId.value;
	return queryString(COMPARISON_QUERY_PARAM) ?? null;
});

function openReport(comparisonId: string) {
	if (props.embedded) {
		localComparisonId.value = comparisonId;
		return;
	}
	void router.push({ query: { ...route.query, [COMPARISON_QUERY_PARAM]: comparisonId } });
}

function closeReport() {
	if (props.embedded) {
		localComparisonId.value = null;
		return;
	}
	void router.push({ query: { ...route.query, [COMPARISON_QUERY_PARAM]: undefined } });
}

// ---------------------------------------------------------------------------
// The comparisons of the agent
// ---------------------------------------------------------------------------

/** The agent whose list has loaded. */
const loadedAgentId = ref<string | null>(null);
/** The agent whose list failed to load. The tab shows an error with Retry for it. */
const failedAgentId = ref<string | null>(null);
const retrying = ref(false);

const createdTime = (summary: ModelComparisonSummary) => Date.parse(summary.createdAt);
/** The comparisons of the agent, newest first by when they started. A demo has none. */
const summaries = computed(() =>
	demo.value
		? []
		: [...comparisonsStore.summariesFor(props.agentId)].sort(
				(a, b) => createdTime(b) - createdTime(a),
			),
);
const isActive = (summary: ModelComparisonSummary) =>
	summary.status === 'queued' || summary.status === 'running';
/** The comparisons that still run, newest first. */
const activeSummaries = computed(() => summaries.value.filter(isActive));
const latestCompleted = computed(() =>
	summaries.value.find((summary) => summary.status === 'completed'),
);
/**
 * The comparisons that this page started, until the list shows them, by id, with the list loads
 * that came back without each one. Several starts can overlap, and their callbacks can arrive in
 * any order. Each one leaves only when the list shows its own run, or when its own bounded wait
 * ends: then the tab shows an error with Retry.
 */
const pendingStarts = ref(new Map<string, number>());
const MAX_START_MISSES = 6;
const pendingIds = computed(() =>
	[...pendingStarts.value].filter(([, misses]) => misses < MAX_START_MISSES).map(([id]) => id),
);
const failedStartIds = computed(() =>
	[...pendingStarts.value].filter(([, misses]) => misses >= MAX_START_MISSES).map(([id]) => id),
);
/** An error with Retry when a started run did not show in time, else pending while one waits. */
const startState = computed<'pending' | 'error' | null>(() => {
	if (failedStartIds.value.length) return 'error';
	return pendingIds.value.length ? 'pending' : null;
});
function setStartMisses(ids: string[], misses: number) {
	if (!ids.length) return;
	const next = new Map(pendingStarts.value);
	for (const id of ids) if (next.has(id)) next.set(id, misses);
	pendingStarts.value = next;
}
/**
 * The comparisons that this page saw run or started, by id. A run can end in any order: an older
 * run can fail or complete after a newer one completed. Its rows stay, so it does not disappear on
 * its final poll.
 */
const seenRunningIds = ref(new Set<string>());
watch(
	summaries,
	(list) => {
		const running = list.filter(isActive).filter((item) => !seenRunningIds.value.has(item.id));
		if (!running.length) return;
		seenRunningIds.value = new Set([...seenRunningIds.value, ...running.map((item) => item.id)]);
	},
	{ immediate: true },
);

/**
 * The comparisons that ended and keep their own rows, newest first: those that failed or were
 * cancelled after the newest completed one started, and those that this page saw run and that
 * ended since in any way, except the newest completed one, whose rows show its results.
 */
const endedSummaries = computed(() =>
	summaries.value.filter((summary) => {
		if (isActive(summary) || summary.id === latestCompleted.value?.id) return false;
		if (seenRunningIds.value.has(summary.id)) return true;
		const endedBadly = summary.status === 'failed' || summary.status === 'cancelled';
		return (
			endedBadly &&
			(!latestCompleted.value || createdTime(summary) > createdTime(latestCompleted.value))
		);
	}),
);
/** The ended comparisons that started after the newest completed one. Their rows come first. */
const newerEndedSummaries = computed(() =>
	endedSummaries.value.filter(
		(summary) =>
			!latestCompleted.value || createdTime(summary) > createdTime(latestCompleted.value),
	),
);
const olderEndedSummaries = computed(() =>
	endedSummaries.value.filter((summary) => !newerEndedSummaries.value.includes(summary)),
);
/** The report of the newest completed comparison. A copy from while it ran does not count. */
const latestReport = computed(() => {
	if (!latestCompleted.value) return undefined;
	const report = comparisonsStore.reportFor(props.agentId, latestCompleted.value.id);
	return report?.status === 'completed' ? report : undefined;
});

/** The newest load of the list. An older load that ends later changes nothing. */
let listGeneration = 0;

async function loadList(): Promise<{ status: string }> {
	const agentId = props.agentId;
	const generation = ++listGeneration;
	let failure: { error: unknown } | null = null;
	try {
		await comparisonsStore.list(props.projectId, agentId);
	} catch (error) {
		failure = { error };
	}
	// A load for a page that closed, for another agent, or older than the newest load, changes
	// nothing and shows no toast.
	if (disposed || generation !== listGeneration || agentId !== props.agentId) {
		if (failure) throw failure.error;
		return { status: 'running' };
	}

	if (failure) {
		// Without a list that loaded before, or after a permanent error such as 404 or 403, the tab
		// shows the error, and Retry loads it again. A passing error keeps the list that loaded
		// before, and polling tries again. Polling stops on the error, so the toast shows once.
		if (loadedAgentId.value !== agentId || isPermanentError(failure.error)) {
			toast.showError(failure.error, i18n.baseText('agentComparison.list.loadError'));
			failedAgentId.value = agentId;
			polling.stop();
			throw failure.error;
		}
	} else {
		loadedAgentId.value = agentId;
		failedAgentId.value = null;
	}

	// The comparisons that this page started. A run that the list shows leaves the set. Every load
	// without it, also a failed load, counts toward its own limit. At the limit, the tab shows an
	// error with Retry. Polling goes on while another start still waits.
	if (pendingStarts.value.size) {
		const shown = new Set(summaries.value.map((summary) => summary.id));
		const next = new Map<string, number>();
		for (const [id, misses] of pendingStarts.value) {
			if (shown.has(id)) continue;
			next.set(id, misses >= MAX_START_MISSES ? misses : misses + 1);
		}
		pendingStarts.value = next;
		if (pendingIds.value.length) {
			if (failure) throw failure.error;
			return { status: 'running' };
		}
		if (failedStartIds.value.length) polling.stop();
	}

	if (failure) throw failure.error;
	// Polling goes on while a comparison runs, so its rows fill in when it ends.
	return { status: activeSummaries.value.length ? 'running' : 'completed' };
}

const polling = useComparisonPolling(loadList, 5000);

function refresh() {
	polling.stop();
	polling.start();
}

async function retry() {
	const agentId = props.agentId;
	retrying.value = true;
	// Retry gives the starts that did not show a new wait.
	const retried = failedStartIds.value;
	setStartMisses(retried, 0);
	const load = loadList();
	const generation = listGeneration;
	// The page can close, the agent can change, or a newer load can start while Retry waits. Then
	// Retry changes nothing: no polling, and no pending state for the other agent.
	const current = () => !disposed && agentId === props.agentId && generation === listGeneration;
	try {
		await load;
		if (current() && (activeSummaries.value.length || startState.value === 'pending')) refresh();
	} catch {
		// The error state comes back. A started comparison that the list still does not show
		// must not stay pending while nothing polls.
		if (current()) setStartMisses(retried, MAX_START_MISSES);
	} finally {
		retrying.value = false;
	}
}

/** The row applied to the draft from this page, until you undo it or leave. */
/**
 * The change applied to the draft from this page, until you undo it or leave. It keeps its own
 * copy of the row, so a newer comparison that replaces the rows does not take away its Undo.
 */
interface AppliedChange {
	rowId: string;
	/** The full model key, with the credential. */
	modelKey: string;
	/** The comparison of the row, so View details still opens its report. */
	comparisonId?: string;
	/** The row as it was when you applied it. Shows when the rows no longer have the model. */
	row?: ModelTableRow;
	/** The fields of the draft that Apply changed. Undo puts back only these. Empty in a demo. */
	fields: AppliedField[];
}
const applied = ref<AppliedChange | null>(null);
/**
 * The applied change while the draft still has every value that Apply set. After the user changed
 * one of them, the row no longer says "Applied" and Undo does not show, so Undo never overwrites a
 * later edit.
 */
const activeApplied = computed(() =>
	applied.value && isStillApplied(props.config ?? null, applied.value.fields)
		? applied.value
		: null,
);
/** The row you picked. Until then, our suggestion, or now. */
const selectedId = ref<string | null>(null);
/** The comparison whose report failed to load. The tab shows an error with Retry for it. */
const reportFailedId = ref<string | null>(null);
const retryingReport = ref(false);

// Another agent has its own rows. Forget what this page picked, applied and started.
watch(
	() => props.agentId,
	() => {
		selectedId.value = null;
		applied.value = null;
		localComparisonId.value = null;
		reportFailedId.value = null;
		stopReportRetries();
		pendingStarts.value = new Map();
		seenRunningIds.value = new Set();
		// The list of the other agent must load again before the tab shows it.
		loadedAgentId.value = null;
		failedAgentId.value = null;
	},
);

// Load the list again when the user comes back from a report, because a comparison that ran can
// have finished since. A demo loads nothing.
// Separate sources, so the watcher runs only when one of the values changes.
watch(
	[() => props.projectId, () => props.agentId, openComparisonId],
	([, , comparisonId]) => {
		if (comparisonId === null && !demo.value) refresh();
		else polling.stop();
	},
	{ immediate: true },
);

// The URL changes the demo, as on back and forward. What the demo picked and applied stays in
// it. A comparison that this page started stays: the list shows it when real data shows again.
watch(demoInUrl, (next) => {
	if (next === demo.value) return;
	demo.value = next;
	selectedId.value = null;
	applied.value = null;
	if (next === null && openComparisonId.value === null) refresh();
	else polling.stop();
});

/**
 * A completed comparison can return its report from while it ran, until the backend writes the
 * final report. The tab loads it again a bounded number of times, then shows an error with Retry.
 */
const REPORT_ATTEMPTS = 5;
const REPORT_RETRY_MS = 3000;
/** The newest chain of report loads. A load from an older chain changes nothing. */
let reportChain = 0;
/** The wait before the next report load. Stop ends it at once, so its promise always settles. */
let reportWait: { timer: ReturnType<typeof setTimeout>; resolve: () => void } | undefined;

function stopReportRetries() {
	reportChain += 1;
	if (reportWait) {
		clearTimeout(reportWait.timer);
		reportWait.resolve();
	}
	reportWait = undefined;
}

async function waitBeforeNextReport() {
	await new Promise<void>((resolve) => {
		const timer = setTimeout(() => {
			reportWait = undefined;
			resolve();
		}, REPORT_RETRY_MS);
		reportWait = { timer, resolve };
	});
}
onBeforeUnmount(stopReportRetries);

async function loadReport(summary: ModelComparisonSummary) {
	stopReportRetries();
	const chain = reportChain;
	const agentId = props.agentId;
	for (let attempt = 1; ; attempt++) {
		try {
			await comparisonsStore.load(props.projectId, agentId, summary.id);
		} catch {
			if (chain === reportChain) reportFailedId.value = summary.id;
			return;
		}
		if (chain !== reportChain) return;
		if (comparisonsStore.reportFor(agentId, summary.id)?.status === 'completed') {
			if (reportFailedId.value === summary.id) reportFailedId.value = null;
			return;
		}
		if (attempt >= REPORT_ATTEMPTS) {
			reportFailedId.value = summary.id;
			return;
		}
		await waitBeforeNextReport();
		if (chain !== reportChain) return;
	}
}

// The list replaces its summary objects on every poll. Only a new agent or a new newest completed
// comparison starts a new chain of report loads, so a poll does not reset the attempts or end a
// Retry.
watch(
	[() => props.agentId, () => latestCompleted.value?.id],
	async () => {
		const summary = latestCompleted.value;
		if (!summary || latestReport.value) return;
		await loadReport(summary);
	},
	{ immediate: true },
);

async function retryReport() {
	if (!latestCompleted.value) return;
	retryingReport.value = true;
	// The tab shows the loading state again until the report is there or the attempts end.
	reportFailedId.value = null;
	try {
		await loadReport(latestCompleted.value);
	} finally {
		retryingReport.value = false;
	}
}

/** The state of the report of the newest completed comparison. The rows wait for it. */
const reportState = computed<'ready' | 'loading' | 'error'>(() => {
	if (!latestCompleted.value || latestReport.value) return 'ready';
	return reportFailedId.value === latestCompleted.value.id ? 'error' : 'loading';
});

function openCompareModal() {
	// The modal can finish after the user went to another agent, or left the page. Then the
	// started comparison belongs to the agent of the modal, and this page does nothing with it.
	const projectId = props.projectId;
	const agentId = props.agentId;
	uiStore.openModalWithData({
		name: AGENT_MODEL_COMPARISON_MODAL_KEY,
		data: {
			projectId,
			agentId,
			// The new comparison shows as a pending row, then as rows that run.
			onStarted: (comparisonId: string) => {
				if (disposed || agentId !== props.agentId || projectId !== props.projectId) return;
				if (demo.value) {
					// A real comparison ends the demo. What the demo picked and applied stays in it.
					demo.value = null;
					selectedId.value = null;
					applied.value = null;
					if (!props.embedded) {
						void router.replace({
							query: { ...route.query, [IMPROVE_DEMO_QUERY_PARAM]: undefined },
						});
					}
				}
				// Add the start. A start that arrives late never replaces a newer one.
				if (!pendingStarts.value.has(comparisonId)) {
					pendingStarts.value = new Map(pendingStarts.value).set(comparisonId, 0);
				}
				// This page started it, so its rows stay whatever status the list first shows for it,
				// also when it already failed after a newer comparison completed.
				if (!seenRunningIds.value.has(comparisonId)) {
					seenRunningIds.value = new Set([...seenRunningIds.value, comparisonId]);
				}
				refresh();
			},
		},
	});
}

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

const NOW_ID = 'now';
const SUGGESTION_ID = 'suggestion';
const PENDING_SUFFIX = ':pending';

/** `provider/model@credential` without the credential. */
const modelOfKey = (modelKey: string) => {
	const at = modelKey.lastIndexOf('@');
	return at < 0 ? modelKey : modelKey.slice(0, at);
};
/** The name a row shows: the model without its provider. */
const shortName = (modelKey: string) => {
	const model = modelOfKey(modelKey);
	return model.slice(model.indexOf('/') + 1);
};

const baseline = computed<ModelAggregate | undefined>(() =>
	latestReport.value?.models.find((model) => model.isBaseline),
);

interface NowModel {
	name: string;
	modelKey: string;
	/** Not known while the agent has comparisons but none completed. */
	numbers?: ModelNumbers;
	/**
	 * When the comparison started. With it, the row is history: the agent no longer runs this
	 * model, or its model is not known. Without it, the row is "Now".
	 */
	since?: string;
}

/**
 * The baseline row. In a demo, the fixture. With real data, the baseline of the newest completed
 * comparison, else the baseline model of the newest comparison, without numbers. `null` without
 * comparisons. It is "Now" only while the agent runs the same model. Else it shows the date of
 * its comparison.
 */
const now = computed<NowModel | null>(() => {
	if (demo.value) return FIXTURE_NOW;
	const source = baseline.value
		? { modelKey: baseline.value.modelKey, createdAt: latestCompleted.value?.createdAt }
		: summaries.value[0] && {
				modelKey: summaries.value[0].baselineModelKey,
				createdAt: summaries.value[0].createdAt,
			};
	if (!source) return null;
	const modelKey = modelOfKey(source.modelKey);
	return {
		name: shortName(source.modelKey),
		modelKey,
		numbers: baseline.value ? aggregateNumbers(baseline.value) : undefined,
		since: props.config?.model === modelKey ? undefined : (source.createdAt ?? ''),
	};
});

/** Our suggestion: only in the suggestion demo. The backend does not recommend a model yet. */
const suggestion = computed(() =>
	demo.value === 'suggestion' && FIXTURE_SUGGESTION ? FIXTURE_SUGGESTION : null,
);

const slotState = computed(() => improveSlotState(demo.value));

type EndedStatus = 'failed' | 'cancelled' | 'completed';
const ENDED_STATUS_KEYS = {
	failed: 'agentComparison.status.failed',
	cancelled: 'agentComparison.status.cancelled',
	completed: 'agentComparison.status.completed',
} as const satisfies Record<EndedStatus, BaseTextKey>;

interface TriedModel {
	id: string;
	comparisonId: string;
	modelKey: string;
	numbers?: ModelNumbers;
	running?: string;
	/** The comparison ended without results on this tab: its status. */
	ended?: string;
	/** The second line of an ended row: why it has no results here. */
	endedSummary?: string;
	/** The comparison that this page started, before the list shows it. */
	pending?: boolean;
}

/**
 * The models you test: the comparison that this page started, then the candidates of the
 * comparisons that run, then of the comparisons that ended after the newest completed one started,
 * then of the newest completed one, then of older comparisons that this page saw end. Each row
 * belongs to one comparison and one model, so the same model in two comparisons shows twice, and
 * one run never hides the result or the failure of another.
 */
const triedModels = computed<TriedModel[]>(() => {
	const rows: TriedModel[] = [];
	for (const id of pendingIds.value) {
		rows.push({
			id: `${id}${PENDING_SUFFIX}`,
			comparisonId: id,
			modelKey: '',
			pending: true,
			running: i18n.baseText('agentComparison.status.queued'),
		});
	}
	for (const summary of activeSummaries.value) {
		for (const modelKey of summary.modelKeys) {
			rows.push({
				id: `${summary.id}:${modelKey}`,
				comparisonId: summary.id,
				modelKey,
				running: i18n.baseText('agentComparison.report.progress', {
					interpolate: {
						finished: String(summary.finishedRuns),
						total: String(summary.totalRuns),
					},
				}),
			});
		}
	}
	const addEnded = (summary: ModelComparisonSummary) => {
		for (const modelKey of summary.modelKeys) {
			rows.push({
				id: `${summary.id}:${modelKey}`,
				comparisonId: summary.id,
				modelKey,
				ended: i18n.baseText(ENDED_STATUS_KEYS[summary.status as EndedStatus]),
				endedSummary: i18n.baseText(
					summary.status === 'completed'
						? 'agentImprove.models.completedEarlier'
						: 'agentImprove.models.ended',
				),
			});
		}
	};
	newerEndedSummaries.value.forEach(addEnded);
	const report = latestReport.value;
	for (const model of report?.models ?? []) {
		if (model.isBaseline || !report) continue;
		rows.push({
			id: `${report.id}:${model.modelKey}`,
			comparisonId: report.id,
			modelKey: model.modelKey,
			numbers: aggregateNumbers(model),
		});
	}
	// Older runs that this page saw end after the newest completed one. Their results are in their
	// own report.
	olderEndedSummaries.value.forEach(addEnded);
	return rows;
});

/** The best value of each metric, among now, the suggestion and the models that finished. */
const winners = computed(() =>
	metricWinners([
		...(now.value?.numbers ? [{ id: NOW_ID, numbers: now.value.numbers }] : []),
		...(suggestion.value ? [{ id: SUGGESTION_ID, numbers: suggestion.value.numbers }] : []),
		...triedModels.value.flatMap((tried) =>
			tried.numbers ? [{ id: tried.id, numbers: tried.numbers }] : [],
		),
		...demoAdded.value.flatMap((added) =>
			added.running ? [] : [{ id: added.id, numbers: added.numbers }],
		),
	]),
);

function goalsPart(delta: LandingDelta): string {
	if (delta.kind === 'goals') {
		return i18n.baseText(
			delta.direction === 'more'
				? 'agentImprove.summary.moreGoals'
				: 'agentImprove.summary.fewerGoals',
			{ adjustToNumber: delta.count, interpolate: { count: String(delta.count) } },
		);
	}
	if (delta.kind === 'points') {
		return i18n.baseText(
			delta.direction === 'up'
				? 'agentImprove.summary.higherGoals'
				: 'agentImprove.summary.lowerGoals',
			{ interpolate: { points: String(delta.points) } },
		);
	}
	return i18n.baseText('agentImprove.summary.sameGoals');
}

function percentPart(delta: LandingDelta | null, metric: 'cost' | 'time'): string | undefined {
	if (delta?.kind !== 'percent') return undefined;
	const key =
		metric === 'cost'
			? delta.direction === 'down'
				? 'agentImprove.summary.cheaper'
				: 'agentImprove.summary.pricier'
			: delta.direction === 'down'
				? 'agentImprove.summary.faster'
				: 'agentImprove.summary.slower';
	return i18n.baseText(key, { interpolate: { percent: String(delta.percent) } });
}

/** One sentence on a switch: "81% cheaper and 42% faster, same goals on your examples". */
function summaryOf(cells: ModelCell[]): string | undefined {
	const deltaOf = (id: ModelCell['id']) => cells.find((cell) => cell.id === id)?.delta ?? null;
	const goals = deltaOf('goals');
	const moved = [percentPart(deltaOf('cost'), 'cost'), percentPart(deltaOf('time'), 'time')].filter(
		(part): part is string => Boolean(part),
	);
	const changes =
		moved.length === 2
			? i18n.baseText('agentImprove.summary.and', {
					interpolate: { first: moved[0], second: moved[1] },
				})
			: moved[0];
	// Without graded runs, the change of the goals is not known. The sentence leaves it out.
	if (!goals) {
		return changes
			? capitalize(i18n.baseText('agentImprove.summary.only', { interpolate: { first: changes } }))
			: undefined;
	}
	const goalsText = goalsPart(goals);
	// When the goals move, they lead. When they hold, the cost and the time lead.
	const [first, second] = goals.kind === 'same' ? [changes, goalsText] : [goalsText, changes];
	const sentence =
		first && second
			? i18n.baseText('agentImprove.summary.sentence', { interpolate: { first, second } })
			: i18n.baseText('agentImprove.summary.only', {
					interpolate: { first: first ?? second ?? goalsText },
				});
	return capitalize(sentence);
}

function capitalize(sentence: string): string {
	return sentence.charAt(0).toLocaleUpperCase() + sentence.slice(1);
}

// ---------------------------------------------------------------------------
// The demo runs: models you add in a demo, and the cards of the examples
// ---------------------------------------------------------------------------

const demoRuns = useImproveDemoRuns();

interface DemoAdded {
	id: string;
	name: string;
	modelKey: string;
	numbers: ModelNumbers;
	results: (typeof DEMO_CANDIDATES)[number]['results'];
	running: boolean;
}
/** The models you added in a demo, newest first. */
const demoAdded = ref<DemoAdded[]>([]);

/** The models that the add row offers in a demo. Real data opens the comparison dialog. */
const demoAddOptions = computed<AddModelOption[]>(() =>
	DEMO_CANDIDATES.map((candidate) => ({ value: candidate.modelKey, label: candidate.name })),
);

function addDemoModel(modelKey?: string) {
	const candidate = DEMO_CANDIDATES.find((item) => item.modelKey === modelKey);
	if (!candidate || !now.value) return;
	// Adding a model that the table has runs it again, in its place.
	const id = `demo:${candidate.modelKey}`;
	const entry: DemoAdded = { ...candidate, id, running: true };
	demoAdded.value = [entry, ...demoAdded.value.filter((item) => item.id !== id)];
	demoRuns.play(id, now.value.name, candidate.name, candidate.results, () => {
		demoAdded.value = demoAdded.value.map((item) =>
			item.id === id ? { ...item, running: false } : item,
		);
		selectedId.value = id;
	});
}

// The demo ends, or changes: the models you added go with it.
watch(demo, () => {
	demoAdded.value = [];
	demoRuns.clear();
	closePage();
});

// ---------------------------------------------------------------------------
// The page of one model: its tests as cards. A card opens in the test pane.
// ---------------------------------------------------------------------------

const sidePane = useAgentRunSidePane();
const agentPreview = inject(OPEN_AGENT_PREVIEW_KEY, undefined);

/** The row whose page is open. Demo only: real rows open their comparison report. */
const pageRowId = ref<string | null>(null);
const pageRow = computed(() =>
	pageRowId.value ? tableRows.value.find((row) => row.id === pageRowId.value) : undefined,
);
const pageExamples = computed(() =>
	pageRowId.value ? (demoRuns.tilesFor(pageRowId.value) ?? []) : [],
);
const openExampleId = computed(() => {
	const open = sidePane.openRun.value?.demoTile;
	return open && pageExamples.value.some((tile) => tile.id === open.id) ? open.id : undefined;
});

function openPage(rowId: string) {
	pageRowId.value = rowId;
	selectedId.value = rowId;
}

function closePage() {
	pageRowId.value = null;
	sidePane.close();
}

function openExample(id: string) {
	const tile = pageExamples.value.find((item) => item.id === id);
	if (!tile) return;
	sidePane.open({ title: tile.title, demoTile: tile });
}

async function testByHand() {
	sidePane.close();
	await agentPreview?.open();
	// Design only: the test chat cannot run another model yet.
	toast.showMessage({
		type: 'info',
		title: i18n.baseText('agentImprove.modelPage.testByHandDemo', {
			interpolate: { model: pageRow.value?.model ?? pageRow.value?.label ?? '' },
		}),
	});
}

onBeforeUnmount(() => sidePane.close());


/** Now. Its numbers are the base of every change in the table. */
const nowRows = computed<ModelTableRow[]>(() => {
	const rows: ModelTableRow[] = [];
	if (now.value) {
		const since = now.value.since;
		rows.push({
			id: NOW_ID,
			kind: 'now',
			label:
				since === undefined
					? i18n.baseText('agentImprove.now')
					: since
						? i18n.baseText('agentImprove.baselineOn', {
								interpolate: { date: formatShortDate(since) },
							})
						: i18n.baseText('agentImprove.baseline'),
			model: now.value.name,
			cells: now.value.numbers ? modelCells(now.value.numbers) : [],
		});
	}
	return rows;
});

const suggestionRows = computed<ModelTableRow[]>(() => {
	if (!suggestion.value) return [];
	const cells = modelCells(suggestion.value.numbers, now.value?.numbers);
	return [
		{
			id: SUGGESTION_ID,
			kind: 'model',
			tone: 'suggestion',
			label: suggestion.value.name,
			tag: i18n.baseText('agentImprove.role.suggested'),
			cells,
			wins: winners.value[SUGGESTION_ID],
			summary: summaryOf(cells),
			// Only the demo has the tests of the suggestion, for its page.
			openable: Boolean(demo.value),
			applied: activeApplied.value?.rowId === SUGGESTION_ID,
		},
	];
});

/** The models you added in a demo: running rows play their cards. */
const demoAddedRows = computed<ModelTableRow[]>(() =>
	demoAdded.value.map((added) => {
		const cells = added.running ? [] : modelCells(added.numbers, now.value?.numbers);
		return {
			id: added.id,
			kind: 'model',
			label: added.name,
			cells,
			wins: added.running ? undefined : winners.value[added.id],
			summary: added.running ? undefined : summaryOf(cells),
			openable: !added.running,
			running: added.running
				? i18n.baseText('agentImprove.models.runningExamples', {
						interpolate: {
							finished: String(demoRuns.finishedCount(added.id)),
							total: String(IMPROVE_EXAMPLES.length),
						},
					})
				: undefined,
			applied: activeApplied.value?.rowId === added.id,
		};
	}),
);

/**
 * Every row of the table, in order: now, our suggestion, then the models you test. The example
 * cards go on last: which row is selected depends on the rows, so the rows cannot read it.
 */
const tableRows = computed<ModelTableRow[]>(() =>
	[
		...nowRows.value,
		...suggestionRows.value,
		...(demo.value ? demoAddedRows.value : triedRows.value),
	],
);

/** The rows of the models you test, without the applied change. */
const latestTriedRows = computed<ModelTableRow[]>(() =>
	triedModels.value.map((tried) => {
		const cells = tried.numbers ? modelCells(tried.numbers, now.value?.numbers) : [];
		return {
			id: tried.id,
			kind: 'model',
			label: tried.pending
				? i18n.baseText('agentImprove.models.pending')
				: shortName(tried.modelKey),
			cells,
			wins: tried.numbers ? winners.value[tried.id] : undefined,
			summary: tried.ended ? tried.endedSummary : tried.numbers ? summaryOf(cells) : undefined,
			openable: !tried.pending,
			running: tried.running,
			ended: tried.ended,
		};
	}),
);

/**
 * The models you test. The row of the applied model says so, with Undo. When the rows no longer
 * have the applied model with results, its row from when you applied it shows instead, without the
 * changes against a baseline that it was not measured with: in place of the row of the same
 * comparison and model when there is one (as when that comparison became history), else at the
 * end. So each key shows once.
 */
const triedRows = computed<ModelTableRow[]>(() => {
	const change = activeApplied.value;
	const appliedHere = (row: ModelTableRow) => {
		const tried = triedModels.value.find((model) => model.id === row.id);
		return Boolean(change && tried?.numbers && tried.modelKey === change.modelKey);
	};
	const rows: ModelTableRow[] = latestTriedRows.value.map((row) => ({
		...row,
		applied: appliedHere(row),
	}));
	const kept = change?.row;
	if (kept && !rows.some((row) => row.applied)) {
		const index = rows.findIndex((row) => row.id === kept.id);
		if (index < 0) rows.push(kept);
		else rows.splice(index, 1, kept);
	}
	return rows;
});

const shownSelectedId = computed(() => {
	const rows = [...suggestionRows.value, ...demoAddedRows.value, ...triedRows.value];
	const picked = rows.find((row) => row.id === selectedId.value && !row.running);
	return picked?.id ?? (suggestion.value ? SUGGESTION_ID : NOW_ID);
});

// A finished row builds its cards when it is first selected.
watch(
	() => [demo.value, shownSelectedId.value] as const,
	([active, rowId]) => {
		if (!active || !now.value) return;
		if (rowId === SUGGESTION_ID && suggestion.value) {
			demoRuns.showFinished(rowId, now.value.name, suggestion.value.name, SUGGESTION_RESULTS);
			return;
		}
		const added = demoAdded.value.find((item) => item.id === rowId);
		if (added && !added.running) {
			demoRuns.showFinished(rowId, now.value.name, added.name, added.results);
		}
	},
	{ immediate: true },
);

function onOpen(rowId: string) {
	if (demo.value) {
		openPage(rowId);
		return;
	}
	const tried = triedModels.value.find((model) => model.id === rowId);
	if (tried && !tried.pending) {
		openReport(tried.comparisonId);
		return;
	}
	// The applied row from an older comparison.
	if (applied.value?.rowId === rowId && applied.value.comparisonId) {
		openReport(applied.value.comparisonId);
	}
}

function modelKeyOfRow(rowId: string): string | undefined {
	const tried = triedModels.value.find((model) => model.id === rowId);
	// A model without results cannot go to the draft.
	return tried?.numbers ? tried.modelKey : undefined;
}

function onApply(rowId: string) {
	// In a demo, Apply and Undo change only this page. The draft keeps its model.
	if (demo.value) {
		if (rowId === SUGGESTION_ID && suggestion.value) {
			applied.value = { rowId, modelKey: suggestion.value.modelKey, fields: [] };
		}
		const added = demoAdded.value.find((item) => item.id === rowId);
		if (added) applied.value = { rowId, modelKey: added.modelKey, fields: [] };
		return;
	}
	const modelKey = modelKeyOfRow(rowId);
	if (!modelKey) return;
	const change = modelChangeFor(
		modelKey,
		props.config ?? null,
		(provider, model) => catalog.value[provider]?.models[model]?.reasoning,
	);
	if (!change) return;
	const fields = appliedFieldsFor(props.config ?? null, change);
	emit('update:config', change);
	const row = latestTriedRows.value.find((item) => item.id === rowId);
	const tried = triedModels.value.find((model) => model.id === rowId);
	applied.value = {
		rowId,
		modelKey,
		comparisonId: tried?.comparisonId,
		fields,
		row: row && {
			...row,
			// Its changes were measured against an older baseline. The values stay.
			cells: tried?.numbers ? modelCells(tried.numbers) : [],
			wins: undefined,
			openable: row.openable,
			applied: true,
		},
	};
}

/** Puts back the fields that Apply changed, while the draft still has the applied values. */
function onUndo() {
	const change = activeApplied.value;
	applied.value = null;
	if (change?.fields.length) emit('update:config', undoChangeFor(change.fields));
}
</script>

<template>
	<AgentModelComparisonReport
		v-if="openComparisonId"
		:key="`${projectId}:${agentId}:${openComparisonId}`"
		:project-id="projectId"
		:agent-id="agentId"
		:comparison-id="openComparisonId"
		:embedded="embedded"
		@back="closeReport"
	/>

	<AgentImproveModelPage
		v-else-if="demo && pageRow"
		:row="pageRow"
		:now-name="now?.name ?? ''"
		:examples="pageExamples"
		:open-example-id="openExampleId"
		:can-apply="canEdit"
		:can-test="canRun && Boolean(agentPreview)"
		:test-disabled-reason="
			agentPreview?.canOpen.value ? undefined : i18n.baseText('agentImprove.modelPage.testBlocked')
		"
		@back="closePage"
		@open-example="openExample"
		@apply="onApply(pageRow.id)"
		@undo="onUndo"
		@test-by-hand="testByHand"
	/>

	<!-- A design demo: fixture data only. Apply to draft changes only this page, not the draft. -->
	<AgentImproveLanding
		v-else-if="demo"
		:rows="tableRows"
		:state="slotState"
		:demo="Boolean(demo)"
		:selected-id="shownSelectedId"
		:can-try="canRun"
		:can-apply="canEdit"
		:add-options="demoAddOptions"
		data-demo="true"
		@select="selectedId = $event"
		@open="onOpen"
		@apply="onApply"
		@undo="onUndo"
		@try-model="addDemoModel"
	/>

	<N8nEmptyState
		v-else-if="failedAgentId === agentId"
		:icon="{ type: 'icon', value: 'circle-alert' }"
		:heading="i18n.baseText('agentComparison.list.loadError')"
		:description="i18n.baseText('agentImprove.loadError.description')"
		data-test-id="agent-improve-error"
	>
		<template #additionalContent>
			<N8nButton
				variant="outline"
				icon="refresh-cw"
				:loading="retrying"
				data-test-id="agent-improve-retry"
				@click="retry"
			>
				{{ i18n.baseText('generic.retry') }}
			</N8nButton>
		</template>
	</N8nEmptyState>

	<N8nLoading2
		v-else-if="loadedAgentId !== agentId"
		:rows="4"
		data-test-id="agent-improve-list-loading"
	/>

	<N8nEmptyState
		v-else-if="startState === 'error'"
		:icon="{ type: 'icon', value: 'circle-alert' }"
		:heading="i18n.baseText('agentComparison.list.loadError')"
		:description="i18n.baseText('agentImprove.loadError.description')"
		data-test-id="agent-improve-start-error"
	>
		<template #additionalContent>
			<N8nButton
				variant="outline"
				icon="refresh-cw"
				:loading="retrying"
				data-test-id="agent-improve-start-retry"
				@click="retry"
			>
				{{ i18n.baseText('generic.retry') }}
			</N8nButton>
		</template>
	</N8nEmptyState>

	<!-- The first comparison started, and the list does not show it yet. -->
	<N8nLoading2
		v-else-if="!summaries.length && startState === 'pending'"
		:rows="4"
		data-test-id="agent-improve-pending"
	/>

	<N8nEmptyState
		v-else-if="!summaries.length"
		:icon="{ type: 'icon', value: 'scale' }"
		:heading="i18n.baseText('agentComparison.list.empty')"
		:description="i18n.baseText('agentComparison.list.emptyDescription')"
		data-test-id="agent-improve-empty"
	>
		<template v-if="canRun" #additionalContent>
			<N8nButton
				variant="outline"
				icon="plus"
				data-test-id="agent-improve-try-another"
				@click="openCompareModal"
			>
				{{ i18n.baseText('agentImprove.tryAnother') }}
			</N8nButton>
		</template>
	</N8nEmptyState>

	<N8nEmptyState
		v-else-if="reportState === 'error'"
		:icon="{ type: 'icon', value: 'circle-alert' }"
		:heading="i18n.baseText('agentComparison.report.loadError')"
		:description="i18n.baseText('agentImprove.loadError.description')"
		data-test-id="agent-improve-report-error"
	>
		<template #additionalContent>
			<N8nButton
				variant="outline"
				icon="refresh-cw"
				:loading="retryingReport"
				data-test-id="agent-improve-report-retry"
				@click="retryReport"
			>
				{{ i18n.baseText('generic.retry') }}
			</N8nButton>
		</template>
	</N8nEmptyState>

	<N8nLoading2
		v-else-if="reportState === 'loading'"
		:rows="4"
		data-test-id="agent-improve-loading"
	/>

	<AgentImproveLanding
		v-else
		:rows="tableRows"
		:state="slotState"
		:demo="Boolean(demo)"
		:selected-id="shownSelectedId"
		:can-try="canRun"
		:can-apply="canEdit"
		@select="selectedId = $event"
		@open="onOpen"
		@apply="onApply"
		@undo="onUndo"
		@try-model="openCompareModal()"
	/>
</template>
