<script setup lang="ts">
/**
 * The Improve tab of an agent, as separate cards of model rows with the metrics as columns: at
 * launch and now; our suggestion under it (or a note); then the models you test. The selected row
 * grows a second line that sums up the switch, with View details and Apply to draft.
 *
 * Real data: the model comparisons of the agent. The newest completed comparison gives "Now" (its
 * baseline) and the finished rows of "Testing other models" (its candidates). A comparison that
 * runs adds its candidates as rows that still run. A comparison that failed or was cancelled after
 * it keeps its rows, with access to its report. "Try another model" starts a comparison. While the
 * report of the newest completed comparison loads, the tab shows a loading state. When it fails to
 * load, the tab shows an error with Retry.
 * View details opens the report of the comparison in the tab, from `?comparison=<id>`. An
 * embedded builder keeps the open report in local state, because it must not change the URL of
 * its host.
 *
 * Fixture data, from `utils/improveFixtures.ts`: "At launch", our suggestion, "Now" and the note
 * under it, only while the agent has no comparison at all. Real data and fixture data never show
 * together. `?quality=good` hides the suggestion and `?quality=few-examples` shows the note for too
 * few examples, for reviews and screenshots.
 */
import type { ModelAggregate, ModelComparisonSummary } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nButton, N8nEmptyState, N8nLoading2 } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useUIStore } from '@/app/stores/ui.store';
import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import AgentModelComparisonReport from '@/features/agents/components/AgentModelComparisonReport.vue';
import AgentImproveLanding from '@/features/agents/components/improve/AgentImproveLanding.vue';
import type { ModelTableRow } from '@/features/agents/components/improve/AgentImproveModelTable.vue';
import { useComparisonPolling } from '@/features/agents/composables/useComparisonPolling';
import { useModelCatalog } from '@/features/agents/composables/useModelCatalog';
import {
	AGENT_MODEL_COMPARISON_MODAL_KEY,
	COMPARISON_QUERY_PARAM,
} from '@/features/agents/constants';
import type { AgentJsonConfig } from '@/features/agents/types';
import { modelChangeFor, undoChangeFor } from '@/features/agents/utils/improve-apply';
import {
	FIXTURE_LAUNCH,
	FIXTURE_NOW,
	FIXTURE_SUGGESTION,
} from '@/features/agents/utils/improveFixtures';
import {
	aggregateNumbers,
	improveSlotState,
	metricWinners,
	modelCells,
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

const summaries = computed(() => comparisonsStore.summariesFor(props.agentId));
const isActive = (summary: ModelComparisonSummary) =>
	summary.status === 'queued' || summary.status === 'running';
/** The comparisons that still run. The list is newest first. */
const activeSummaries = computed(() => summaries.value.filter(isActive));
const latestCompleted = computed(() =>
	summaries.value.find((summary) => summary.status === 'completed'),
);
/** The comparison that this page started for the agent. The list can still miss it. */
const startedId = ref<string | null>(null);
/** The last load of the list for this agent failed. */
const listFailed = ref(false);
/**
 * How many loads of the list came back without the comparison that this page started. The list
 * can lag behind the start, so polling goes on for a while before the tab gives up.
 */
const startMisses = ref(0);
const MAX_START_MISSES = 6;
/**
 * The agent has a comparison of its own, also one that this page just started. Then the tab shows
 * no fixture data.
 */
const hasRealComparison = computed(() => summaries.value.length > 0 || startedId.value !== null);
/**
 * The comparison that this page started, while the list does not show it yet: pending until the
 * list loads, or an error with Retry when the list fails to load.
 */
const startState = computed<'pending' | 'error' | null>(() => {
	const id = startedId.value;
	if (id === null || summaries.value.some((summary) => summary.id === id)) return null;
	return listFailed.value || startMisses.value >= MAX_START_MISSES ? 'error' : 'pending';
});
/**
 * The comparisons that failed or were cancelled after the newest completed one. Their rows stay,
 * so a run that ends badly does not disappear from the tab.
 */
const endedSummaries = computed(() => {
	const newer = latestCompleted.value
		? summaries.value.slice(0, summaries.value.indexOf(latestCompleted.value))
		: summaries.value;
	return newer.filter((summary) => summary.status === 'failed' || summary.status === 'cancelled');
});
/** The report of the newest completed comparison. A copy from while it ran does not count. */
const latestReport = computed(() => {
	if (!latestCompleted.value) return undefined;
	const report = comparisonsStore.reportFor(props.agentId, latestCompleted.value.id);
	return report?.status === 'completed' ? report : undefined;
});

/** The newest load of the list. An older load that ends later changes nothing. */
let listGeneration = 0;

async function loadList() {
	const agentId = props.agentId;
	const generation = ++listGeneration;
	try {
		await comparisonsStore.list(props.projectId, agentId);
		if (generation !== listGeneration || agentId !== props.agentId) return { status: 'running' };
		loadedAgentId.value = agentId;
		failedAgentId.value = null;
		listFailed.value = false;
	} catch (error) {
		if (generation !== listGeneration || agentId !== props.agentId) throw error;
		listFailed.value = true;
		if (loadedAgentId.value !== agentId) {
			// A list that loaded before stays on the page. Without one, the tab shows the error,
			// and Retry loads it again. Polling stops, so the toast shows once.
			toast.showError(error, i18n.baseText('agentComparison.list.loadError'));
			failedAgentId.value = agentId;
			polling.stop();
		}
		throw error;
	}
	// The comparison that this page started is not in the list yet. Poll again, a bounded number
	// of times, then the tab shows an error with Retry.
	if (startState.value === 'pending') {
		startMisses.value += 1;
		if (startMisses.value < MAX_START_MISSES) return { status: 'running' };
	}
	// Polling goes on while a comparison runs, so its rows fill in when it ends.
	return { status: activeSummaries.value.length ? 'running' : 'completed' };
}

const polling = useComparisonPolling(loadList, 5000);

function refresh() {
	polling.stop();
	polling.start();
}

async function retry() {
	retrying.value = true;
	startMisses.value = 0;
	try {
		await loadList();
		if (activeSummaries.value.length || startState.value === 'pending') refresh();
	} catch {
		// The error state stays.
	} finally {
		retrying.value = false;
	}
}

// Load the list again when the user comes back from a report, because a comparison that ran can
// have finished since.
watch(
	() => [props.projectId, props.agentId, openComparisonId.value] as const,
	([, , comparisonId]) => {
		if (comparisonId === null) refresh();
		else polling.stop();
	},
	{ immediate: true },
);

/** The comparison whose report failed to load. The tab shows an error with Retry for it. */
const reportFailedId = ref<string | null>(null);
const retryingReport = ref(false);

async function loadReport(summary: ModelComparisonSummary) {
	const agentId = props.agentId;
	try {
		await comparisonsStore.load(props.projectId, agentId, summary.id);
		if (reportFailedId.value === summary.id) reportFailedId.value = null;
	} catch {
		if (agentId === props.agentId) reportFailedId.value = summary.id;
	}
}

watch(
	latestCompleted,
	async (summary) => {
		if (!summary || latestReport.value) return;
		await loadReport(summary);
	},
	{ immediate: true },
);

async function retryReport() {
	if (!latestCompleted.value) return;
	retryingReport.value = true;
	try {
		await loadReport(latestCompleted.value);
	} finally {
		retryingReport.value = false;
	}
}

/**
 * The state of the report of the newest completed comparison. The tab does not show the rows
 * until the report is there, so it never fills the gap with fixture data.
 */
const reportState = computed<'ready' | 'loading' | 'error'>(() => {
	if (!latestCompleted.value || latestReport.value) return 'ready';
	return reportFailedId.value === latestCompleted.value.id ? 'error' : 'loading';
});

function openCompareModal() {
	uiStore.openModalWithData({
		name: AGENT_MODEL_COMPARISON_MODAL_KEY,
		data: {
			projectId: props.projectId,
			agentId: props.agentId,
			// The new comparison shows as rows that run. Its report opens from View details.
			onStarted: (comparisonId: string) => {
				startedId.value = comparisonId;
				startMisses.value = 0;
				refresh();
			},
		},
	});
}

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

const NOW_ID = 'now';
const LAUNCH_ID = 'launch';
const SUGGESTION_ID = 'suggestion';

const fixture = computed(() => queryString('quality'));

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
}

/**
 * Now: the baseline of the newest completed comparison. With comparisons but none completed, the
 * baseline model of the newest one, without numbers. Without any comparison, the fixture.
 */
const now = computed<NowModel>(() => {
	if (baseline.value) {
		return {
			name: shortName(baseline.value.modelKey),
			modelKey: modelOfKey(baseline.value.modelKey),
			numbers: aggregateNumbers(baseline.value),
		};
	}
	const newest = summaries.value[0];
	if (newest) {
		return {
			name: shortName(newest.baselineModelKey),
			modelKey: modelOfKey(newest.baselineModelKey),
		};
	}
	return FIXTURE_NOW;
});

/**
 * Our suggestion (fixture). `?quality=good` and `?quality=few-examples` hide it. It shows only
 * while the agent has no comparison, because fixture numbers do not compare with real ones. The
 * backend does not recommend a model yet.
 */
const suggestion = computed(() => {
	if (fixture.value === 'good' || fixture.value === 'few-examples') return null;
	if (hasRealComparison.value) return null;
	if (!FIXTURE_SUGGESTION || FIXTURE_SUGGESTION.modelKey === now.value.modelKey) return null;
	return FIXTURE_SUGGESTION;
});

const slotState = computed(() =>
	improveSlotState(fixture.value, Boolean(suggestion.value), hasRealComparison.value),
);

interface TriedModel {
	id: string;
	comparisonId: string;
	modelKey: string;
	numbers?: ModelNumbers;
	running?: string;
	/** The comparison failed or was cancelled: its status. */
	ended?: string;
}

/**
 * The models you test: the candidates of the comparisons that run, then of the comparisons that
 * failed or were cancelled after the newest completed one, then of the newest completed one. A
 * model shows once, with its newest result.
 */
const triedModels = computed<TriedModel[]>(() => {
	const seen = new Set<string>();
	const rows: TriedModel[] = [];
	for (const summary of activeSummaries.value) {
		for (const modelKey of summary.modelKeys) {
			if (seen.has(modelKey)) continue;
			seen.add(modelKey);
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
	for (const summary of endedSummaries.value) {
		for (const modelKey of summary.modelKeys) {
			if (seen.has(modelKey)) continue;
			seen.add(modelKey);
			rows.push({
				id: `${summary.id}:${modelKey}`,
				comparisonId: summary.id,
				modelKey,
				ended: i18n.baseText(
					summary.status === 'cancelled'
						? 'agentComparison.status.cancelled'
						: 'agentComparison.status.failed',
				),
			});
		}
	}
	const report = latestReport.value;
	for (const model of report?.models ?? []) {
		if (model.isBaseline || seen.has(model.modelKey) || !report) continue;
		seen.add(model.modelKey);
		rows.push({
			id: `${report.id}:${model.modelKey}`,
			comparisonId: report.id,
			modelKey: model.modelKey,
			numbers: aggregateNumbers(model),
		});
	}
	return rows;
});

/** The best value of each metric, among now, the suggestion and the models that finished. */
const winners = computed(() =>
	metricWinners([
		...(now.value.numbers ? [{ id: NOW_ID, numbers: now.value.numbers }] : []),
		...(suggestion.value ? [{ id: SUGGESTION_ID, numbers: suggestion.value.numbers }] : []),
		...triedModels.value.flatMap((tried) =>
			tried.numbers ? [{ id: tried.id, numbers: tried.numbers }] : [],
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

/** The row applied to the draft from this page, until you undo it or leave. */
const appliedId = ref<string | null>(null);
const undoChange = ref<Partial<AgentJsonConfig> | null>(null);

/**
 * At launch and now. At launch is fixture data, so it shows only while the agent has no
 * comparison. It also hides when the agent still runs the model it launched with.
 */
const baselineRows = computed<ModelTableRow[]>(() => [
	...(hasRealComparison.value || FIXTURE_LAUNCH.modelKey === now.value.modelKey
		? []
		: [
				{
					id: LAUNCH_ID,
					kind: 'launch' as const,
					label: i18n.baseText('agentImprove.atLaunch'),
					model: FIXTURE_LAUNCH.name,
					cells: modelCells(FIXTURE_LAUNCH.numbers),
				},
			]),
	{
		id: NOW_ID,
		kind: 'now',
		label: i18n.baseText('agentImprove.now'),
		model: now.value.name,
		cells: now.value.numbers ? modelCells(now.value.numbers) : [],
	},
]);

const suggestionRows = computed<ModelTableRow[]>(() => {
	if (!suggestion.value) return [];
	const cells = modelCells(suggestion.value.numbers, now.value.numbers);
	return [
		{
			id: SUGGESTION_ID,
			kind: 'model',
			label: i18n.baseText('agentImprove.role.suggestion'),
			model: suggestion.value.name,
			cells,
			wins: winners.value[SUGGESTION_ID],
			summary: summaryOf(cells),
			applied: appliedId.value === SUGGESTION_ID,
		},
	];
});

const triedRows = computed<ModelTableRow[]>(() =>
	triedModels.value.map((tried) => {
		const cells = tried.numbers ? modelCells(tried.numbers, now.value.numbers) : [];
		return {
			id: tried.id,
			kind: 'model',
			label: shortName(tried.modelKey),
			cells,
			wins: tried.numbers ? winners.value[tried.id] : undefined,
			summary: tried.ended
				? i18n.baseText('agentImprove.models.ended')
				: tried.numbers
					? summaryOf(cells)
					: undefined,
			openable: true,
			running: tried.running,
			ended: tried.ended,
			applied: appliedId.value === tried.id,
		};
	}),
);

/** The row you picked. Until then, our suggestion. */
const selectedId = ref<string | null>(null);
const shownSelectedId = computed(() => {
	const rows = [...suggestionRows.value, ...triedRows.value];
	const picked = rows.find((row) => row.id === selectedId.value && !row.running);
	return picked?.id ?? (suggestion.value ? SUGGESTION_ID : NOW_ID);
});

// Another agent has its own rows. Forget what this page picked and applied.
watch(
	() => props.agentId,
	() => {
		selectedId.value = null;
		appliedId.value = null;
		undoChange.value = null;
		localComparisonId.value = null;
		reportFailedId.value = null;
		startedId.value = null;
		listFailed.value = false;
		startMisses.value = 0;
		// The list of the other agent must load again before the tab shows it. A marker from an
		// earlier visit must not let fixture data show for an agent with real comparisons.
		loadedAgentId.value = null;
		failedAgentId.value = null;
	},
);

function onOpen(rowId: string) {
	const tried = triedModels.value.find((model) => model.id === rowId);
	if (tried) openReport(tried.comparisonId);
}

function modelKeyOfRow(rowId: string): string | undefined {
	if (rowId === SUGGESTION_ID) return suggestion.value?.modelKey;
	const tried = triedModels.value.find((model) => model.id === rowId);
	// A model without results cannot go to the draft.
	return tried?.numbers ? tried.modelKey : undefined;
}

function onApply(rowId: string) {
	const modelKey = modelKeyOfRow(rowId);
	if (!modelKey) return;
	const before = undoChangeFor(props.config ?? null);
	const change = modelChangeFor(
		modelKey,
		props.config ?? null,
		(provider, model) => catalog.value[provider]?.models[model]?.reasoning,
	);
	if (!change) return;
	emit('update:config', change);
	undoChange.value = before;
	appliedId.value = rowId;
}

/** Puts the model of the draft back. */
function onUndo() {
	if (undoChange.value) emit('update:config', undoChange.value);
	undoChange.value = null;
	appliedId.value = null;
}
</script>

<template>
	<AgentModelComparisonReport
		v-if="openComparisonId"
		:key="openComparisonId"
		:project-id="projectId"
		:agent-id="agentId"
		:comparison-id="openComparisonId"
		@back="closeReport"
	/>

	<N8nEmptyState
		v-else-if="failedAgentId === agentId && loadedAgentId !== agentId"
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

	<N8nEmptyState
		v-else-if="loadedAgentId === agentId && startState === 'error'"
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

	<N8nLoading2
		v-else-if="loadedAgentId === agentId && startState === 'pending'"
		:rows="4"
		data-test-id="agent-improve-pending"
	/>

	<N8nEmptyState
		v-else-if="loadedAgentId === agentId && reportState === 'error'"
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
		v-else-if="loadedAgentId === agentId && reportState === 'loading'"
		:rows="4"
		data-test-id="agent-improve-loading"
	/>

	<AgentImproveLanding
		v-else-if="loadedAgentId === agentId"
		:baseline-rows="baselineRows"
		:suggestion-rows="suggestionRows"
		:tried-rows="triedRows"
		:state="slotState"
		:selected-id="shownSelectedId"
		:can-try="canRun"
		:can-apply="canEdit"
		@select="selectedId = $event"
		@open="onOpen"
		@apply="onApply"
		@undo="onUndo"
		@try-model="openCompareModal"
	/>
</template>
