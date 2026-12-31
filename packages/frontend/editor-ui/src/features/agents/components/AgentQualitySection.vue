<script setup lang="ts">
/**
 * The agent's Quality tab (labelled "Improve"): the model of now, and the models that the builder tried on the examples
 * (the gold cases), each with its numbers: goals reached, cost and time for each chat. "Try another
 * model" replays the examples with that model in a real comparison. The row shows a run tile while
 * the comparison runs, then its numbers. A finished model opens its comparison from the `comparison`
 * query, and "Apply to draft" sets the model of the agent.
 */
import { useToast } from '@n8n/composables/useToast';
import { useI18n } from '@n8n/i18n';
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { convertToDisplayDate } from '@/app/utils/formatters/dateFormatter';
import { useAgentQualityDecisionsStore } from '@/features/agents/agentQualityDecisions.store';
import AgentModelComparisonReport from '@/features/agents/components/AgentModelComparisonReport.vue';
import AgentQualityLanding from '@/features/agents/components/quality/AgentQualityLanding.vue';
import type { ModelTableRow } from '@/features/agents/components/quality/AgentQualityModelTable.vue';
import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';
import { useModelCatalog } from '@/features/agents/composables/useModelCatalog';
import { useQualityModels } from '@/features/agents/composables/useQualityModels';
import { resolveModelCapabilities } from '@/features/agents/provider-capabilities';
import type { AgentJsonConfig } from '@/features/agents/types';
import { COMPARISON_QUERY_PARAM } from '@/features/agents/constants';
import type { AppliedTry } from '@/features/agents/utils/applied-try';
import { sanitizeModelId } from '@/features/agents/utils/model-string';
import { normalizeWebSearchForModelChange } from '@/features/agents/utils/nativeWebSearch';
import { normalizePromptCachingForModelChange } from '@/features/agents/utils/promptCaching';
import {
	improveSlotState,
	metricWinners,
	modelCells,
	type LandingDelta,
	type ModelCell,
} from '@/features/agents/utils/quality-landing';
import { normalizeReasoningForModelChange } from '@/features/agents/utils/reasoning';

const props = defineProps<{
	projectId: string;
	agentId: string;
	agentName?: string;
	/** The agent's config, so "Apply to draft" can change its model. */
	config?: AgentJsonConfig | null;
	/** The published version. The decisions load again when it changes. */
	activeVersionId?: string | null;
}>();

const emit = defineEmits<{ 'update:config': [changes: Partial<AgentJsonConfig>] }>();

const i18n = useI18n();
const route = useRoute();
const router = useRouter();
const toast = useToast();
const { catalog } = useModelCatalog();
const decisionsStore = useAgentQualityDecisionsStore();
const { canUpdate } = useAgentPermissions(() => props.projectId);
const sidePane = useAgentRunSidePane();

// The side pane is module state. A run that a comparison opened must not stay over the test chat
// when the builder leaves the tab.
onBeforeUnmount(() => sidePane.close());

const queryString = (key: string) => {
	const value = route.query[key];
	return typeof value === 'string' && value ? value : undefined;
};

const openComparisonId = computed(() => queryString(COMPARISON_QUERY_PARAM) ?? null);
const arrivedFrom = computed(() => {
	const from = queryString('from');
	return from === 'inbox' || from === 'slack' || from === 'quality' ? from : undefined;
});

async function closeComparison() {
	await router.replace({
		query: {
			...route.query,
			[COMPARISON_QUERY_PARAM]: undefined,
			candidate: undefined,
			from: undefined,
		},
	});
}

/** The comparisons name a model as `provider/model@credentialId`. */
const currentModelKey = computed(() =>
	props.config?.model && props.config.credential
		? `${props.config.model}@${props.config.credential}`
		: undefined,
);

const {
	exampleCount,
	tried,
	nowNumbers,
	tryModels,
	credentialsByProvider,
	selectCredential,
	catalogLoading,
	tryPicked,
	retry,
	remove,
	isChecking,
	checkRun,
} = useQualityModels({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	currentModelKey: () => currentModelKey.value,
});

const slotState = computed(() =>
	isChecking.value ? 'checking' : improveSlotState(exampleCount.value),
);

// ---------------------------------------------------------------------------
// The rows
// ---------------------------------------------------------------------------

const NOW_ID = 'now';

/** The tried models that have a result, with the numbers that compare them with now. */
const finished = computed(() =>
	tried.value.flatMap((row) =>
		row.hasResult && row.numbers ? [{ ...row, numbers: row.numbers }] : [],
	),
);

/** The best value of each metric, among now and the models that have a result. */
const winners = computed(() =>
	nowNumbers.value
		? metricWinners([
				{ id: NOW_ID, numbers: nowNumbers.value },
				...finished.value.map((row) => ({ id: row.modelKey, numbers: row.numbers })),
			])
		: {},
);

function goalsPart(delta: LandingDelta): string {
	if (delta.kind !== 'goals') return i18n.baseText('agentQuality.models.summary.sameGoals');
	return i18n.baseText(
		delta.direction === 'more'
			? 'agentQuality.models.summary.moreGoals'
			: 'agentQuality.models.summary.fewerGoals',
		{ adjustToNumber: delta.count, interpolate: { count: String(delta.count) } },
	);
}

function percentPart(delta: LandingDelta, metric: 'cost' | 'time'): string | undefined {
	if (delta.kind !== 'percent') return undefined;
	const key =
		metric === 'cost'
			? delta.direction === 'down'
				? 'agentQuality.models.summary.cheaper'
				: 'agentQuality.models.summary.pricier'
			: delta.direction === 'down'
				? 'agentQuality.models.summary.faster'
				: 'agentQuality.models.summary.slower';
	return i18n.baseText(key, { interpolate: { percent: String(delta.percent) } });
}

/** One sentence on a switch: "81% cheaper and 42% faster, same goals on your examples". */
function summaryOf(cells: ModelCell[]): string | undefined {
	const deltaOf = (id: ModelCell['id']) => cells.find((cell) => cell.id === id)?.delta;
	const goals = deltaOf('goals');
	const cost = deltaOf('cost');
	const time = deltaOf('time');
	// A cost or a time that is not measured has no change, and the sentence leaves it out. So do the
	// goals when a success rate is unknown.
	if (!cost && !time) return undefined;
	const moved = [
		cost ? percentPart(cost, 'cost') : undefined,
		time ? percentPart(time, 'time') : undefined,
	].filter((part): part is string => Boolean(part));
	const changes =
		moved.length === 2
			? i18n.baseText('agentQuality.models.summary.and', {
					interpolate: { first: moved[0], second: moved[1] },
				})
			: moved[0];
	const goalsText = goals ? goalsPart(goals) : undefined;
	// When the goals move, they lead. When they hold, the cost and the time lead.
	const [first, second] = goals?.kind === 'goals' ? [goalsText, changes] : [changes, goalsText];
	const only = first ?? second;
	if (!only) return undefined;
	const sentence =
		first && second
			? i18n.baseText('agentQuality.models.summary.sentence', { interpolate: { first, second } })
			: i18n.baseText('agentQuality.models.summary.only', { interpolate: { first: only } });
	return sentence.charAt(0).toLocaleUpperCase() + sentence.slice(1);
}

/**
 * The sentence on the model of the open comparison, for "What we found" on its page. The rows of one
 * scheduled check share its comparison, so the model in the URL picks the row.
 */
const openFound = computed(() => {
	const candidate = queryString('candidate');
	const rows = tried.value.filter(({ comparisonId }) => comparisonId === openComparisonId.value);
	const row =
		rows.find(({ modelKey }) => modelKey === candidate) ??
		(rows.length === 1 ? rows[0] : undefined);
	return row?.hasResult && row.numbers
		? summaryOf(modelCells(row.numbers, row.baselineNumbers ?? undefined))
		: undefined;
});

// ---------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------

function decisionText(
	kind: 'published' | 'undone' | 'dismissed',
	by: { userName: string | null; at: string },
): string {
	return i18n.baseText(`agentQuality.decision.${kind}`, {
		interpolate: {
			user: by.userName ?? i18n.baseText('agentQuality.decision.unknownUser'),
			date: convertToDisplayDate(by.at).date,
		},
	});
}

/** The decision that the Now row shows: what the team published. */
const nowDecision = computed<ModelTableRow['decision']>(() => {
	const key = currentModelKey.value;
	const published = key ? decisionsStore.publishedFor(key) : undefined;
	return published?.decision === 'published'
		? { kind: 'published', text: decisionText('published', published) }
		: undefined;
});

/** The decision of a tried row: a dismissal of it against now wins, then an undone publish. */
function candidateDecision(modelKey: string): ModelTableRow['decision'] {
	const baseline = currentModelKey.value;
	const dismissal = baseline ? decisionsStore.dismissalFor(baseline, modelKey) : undefined;
	if (dismissal) return { kind: 'dismissed', text: decisionText('dismissed', dismissal) };
	const published = decisionsStore.publishedFor(modelKey);
	return published?.decision === 'undone'
		? { kind: 'undone', text: decisionText('undone', published) }
		: undefined;
}

function loadDecisions() {
	decisionsStore.load(props.projectId, props.agentId).catch(() => {
		// The labels are missing until the next load. The table still works.
	});
}

onMounted(loadDecisions);
watch(() => [props.projectId, props.agentId, props.activeVersionId], loadDecisions);

async function keepCurrent(modelKey: string) {
	const row = tried.value.find((item) => item.modelKey === modelKey);
	if (!row) return;
	try {
		await decisionsStore.dismiss(props.projectId, props.agentId, row.comparisonId, modelKey);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentQuality.decision.error'));
	}
}

async function undoDismissal(modelKey: string) {
	const baseline = currentModelKey.value;
	if (!baseline) return;
	try {
		await decisionsStore.undoDismissal(props.projectId, props.agentId, baseline, modelKey);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentQuality.decision.error'));
	}
}

const baselineRows = computed<ModelTableRow[]>(() => [
	{
		id: NOW_ID,
		kind: 'now',
		label: i18n.baseText('agentQuality.landing.now'),
		model: props.config?.model,
		cells: nowNumbers.value ? modelCells(nowNumbers.value) : [],
		decision: nowDecision.value,
	},
]);

/** Why a row has no numbers: the comparison failed, was stopped, or ended without a result. */
function failedReason(row: (typeof tried.value)[number]): string | undefined {
	if (row.status === 'failed') {
		return row.error ?? i18n.baseText('agentQuality.models.failed.generic');
	}
	if (row.status === 'cancelled') return i18n.baseText('agentQuality.models.failed.cancelled');
	if (row.status === 'completed' && !row.hasResult) {
		return i18n.baseText('agentQuality.models.failed.noResult');
	}
	return undefined;
}

const triedRows = computed<ModelTableRow[]>(() =>
	tried.value.map((row) => {
		const failed = failedReason(row);
		const running = row.status === undefined || row.status === 'queued' || row.status === 'running';
		const cells =
			row.hasResult && row.numbers ? modelCells(row.numbers, row.baselineNumbers ?? undefined) : [];
		return {
			id: row.modelKey,
			kind: 'model',
			label: row.model,
			cells,
			wins: row.hasResult ? winners.value[row.modelKey] : undefined,
			summary: row.hasResult ? summaryOf(cells) : undefined,
			openable: row.hasResult,
			// A model with an unknown success rate has nothing that supports a switch.
			canApply: row.numbers?.total !== 0,
			removable: row.removable,
			applied: appliedKey.value === row.modelKey,
			decision: candidateDecision(row.modelKey),
			failed,
			running: running
				? i18n.baseText('agentQuality.models.replaying', {
						adjustToNumber: exampleCount.value,
						interpolate: { count: String(exampleCount.value) },
					})
				: undefined,
			// The tile stays after the run, so its card can close with the content still in it.
			run: {
				open: running,
				title: i18n.baseText('agentQuality.models.replayTitle', {
					interpolate: { model: row.model },
				}),
				phase: row.tile.phase,
				lines: row.tile.lines,
				focusLineId: row.tile.focusLineId,
				startedAt: row.tile.startedAt,
			},
		};
	}),
);

// ---------------------------------------------------------------------------
// The selected row
// ---------------------------------------------------------------------------

/** The row you picked. Until then, the newest model with a known success rate, or else now. */
const selectedId = ref<string | null>(null);
const selectedRow = computed(() =>
	finished.value.find(
		(row) =>
			row.modelKey ===
			(selectedId.value ??
				finished.value.filter(({ numbers }) => numbers.total > 0).at(-1)?.modelKey),
	),
);
const shownSelectedId = computed(() => selectedRow.value?.modelKey ?? NOW_ID);

function select(id: string) {
	selectedId.value = id;
}

async function openRow(modelKey: string) {
	const row = tried.value.find((item) => item.modelKey === modelKey);
	if (!row?.hasResult) return;
	await router.replace({
		query: { ...route.query, [COMPARISON_QUERY_PARAM]: row.comparisonId, candidate: modelKey },
	});
}

async function removeRow(modelKey: string) {
	if (selectedId.value === modelKey) selectedId.value = null;
	await remove(modelKey);
}

// ---------------------------------------------------------------------------
// Apply to draft
// ---------------------------------------------------------------------------

/**
 * Sets the agent's model, as the model picker of the Build tab does: the model, and the settings
 * that depend on what the new model supports. The builder saves the config as for any other edit.
 * A comparison names `provider/model@credentialId`.
 */
function applyModel(modelKey: string): boolean {
	const at = modelKey.lastIndexOf('@');
	const slash = modelKey.indexOf('/');
	if (slash < 0) return false;
	const provider = modelKey.slice(0, slash);
	const modelName = sanitizeModelId(provider, modelKey.slice(slash + 1, at < 0 ? undefined : at));
	const model = `${provider}/${modelName}`;
	const sameProvider = props.config?.model?.startsWith(`${provider}/`) ?? false;
	const credential =
		at < 0 ? (sameProvider ? props.config?.credential : null) : modelKey.slice(at + 1);
	const capabilities = resolveModelCapabilities(model);
	const webSearchChanges = normalizeWebSearchForModelChange(
		props.config ?? null,
		capabilities.webSearch,
	);
	const webSearchConfig =
		'config' in webSearchChanges ? webSearchChanges.config : props.config?.config;
	const promptCachingChanges = normalizePromptCachingForModelChange(
		webSearchConfig,
		capabilities.promptCaching,
	);
	const normalizedConfig =
		'config' in promptCachingChanges ? promptCachingChanges.config : webSearchConfig;
	const reasoningChanges = normalizeReasoningForModelChange(
		normalizedConfig,
		catalog.value[provider]?.models[modelName]?.reasoning,
	);
	emit('update:config', {
		model,
		credential: credential ?? undefined,
		...webSearchChanges,
		...promptCachingChanges,
		...reasoningChanges,
	});
	return true;
}

/** What Undo puts back: the parts of the config that Apply to draft can change. */
interface UndoApply {
	modelKey: string;
	config: Partial<AgentJsonConfig>;
}
const lastApply = shallowRef<UndoApply | null>(null);
/** The model applied to the draft from a row, until you undo it or leave. */
const appliedKey = ref<string | null>(null);

/** Applies a change from a row: the row says so, with Undo. */
function applyChange(change: AppliedTry) {
	const before: Partial<AgentJsonConfig> = {
		model: props.config?.model,
		credential: props.config?.credential,
		config: props.config?.config,
		providerTools: props.config?.providerTools,
	};
	if (!applyModel(change.modelKey)) return;
	lastApply.value = { modelKey: change.modelKey, config: before };
	appliedKey.value = change.modelKey;
}

function onApply() {
	const row = selectedRow.value;
	if (!row) return;
	applyChange({
		type: 'model',
		modelKey: row.modelKey,
		model: row.model,
		sourceReportId: row.comparisonId,
	});
}

/** Puts the model of the draft back. */
function onUndo() {
	const last = lastApply.value;
	if (last && last.modelKey === appliedKey.value) emit('update:config', last.config);
	lastApply.value = null;
	appliedKey.value = null;
}
</script>

<template>
	<div :class="$style.root">
		<AgentModelComparisonReport
			v-if="openComparisonId"
			:key="openComparisonId"
			:project-id="projectId"
			:agent-id="agentId"
			:comparison-id="openComparisonId"
			:found="openFound"
			:initial-candidate-key="queryString('candidate')"
			:arrived-from="arrivedFrom"
			@back="closeComparison"
		/>

		<div v-else :class="$style.home" data-test-id="agent-quality-home">
			<AgentQualityLanding
				:baseline-rows="baselineRows"
				:tried-rows="triedRows"
				:state="slotState"
				:check-run="checkRun"
				:selected-id="shownSelectedId"
				:project-id="projectId"
				:try-models="tryModels"
				:try-credentials="credentialsByProvider"
				:models-loading="catalogLoading"
				:can-keep="canUpdate"
				@select="select"
				@open="openRow"
				@remove="removeRow"
				@apply="onApply"
				@undo="onUndo"
				@keep="keepCurrent"
				@undo-dismissal="undoDismissal"
				@retry="retry"
				@pick-model="(selection) => tryPicked(selection.provider, selection.model)"
				@select-credential="selectCredential"
			/>
		</div>
	</div>
</template>

<style module lang="scss">
// The tab panel sets the padding and the gap between cards, as on the other builder tabs.
.root,
.home {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--lg);
	width: 100%;
}
</style>
