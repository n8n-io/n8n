<script setup lang="ts">
/**
 * The report of one model comparison, shown inside the agent's Quality tab. It polls while the
 * comparison runs. The comparison block shows
 * the baseline ("Now") against one candidate ("Trying"), with one run tile for each gold case. Its
 * numbers and buttons appear when every row has finished. "Switch" hands the change to the parent.
 */
import type { ModelComparisonStatus } from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { N8nBadge, N8nButton, N8nIconButton, N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { computed, onMounted, ref, toRef } from 'vue';

import { useAgentComparisonsStore } from '@/features/agents/agentComparisons.store';
import AgentModelComparisonRunTiles from '@/features/agents/components/AgentModelComparisonRunTiles.vue';
import AgentModelComparisonBlock from '@/features/agents/components/AgentModelComparisonBlock.vue';
import AgentQualityChangeDetail, {
	type DetailLane,
} from '@/features/agents/components/quality/AgentQualityChangeDetail.vue';
import type {
	AgentRunLineData,
	AgentRunLineKind,
} from '@/features/agents/components/runs/agentRunTile.types';
import { useAgentSessionsStore } from '@/features/agents/agentSessions.store';
import { useComparisonRunTiles } from '@/features/agents/composables/useComparisonRunTiles';
import { useComparisonPolling } from '@/features/agents/composables/useComparisonPolling';
import { detailRows, type DetailRow } from '@/features/agents/utils/change-detail';
import { comparisonBlockMetrics } from '@/features/agents/utils/comparison-format';
import AgentPanel from '@/features/agents/components/AgentPanel.vue';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';

const props = defineProps<{
	projectId: string;
	agentId: string;
	comparisonId: string;
	/** The candidate to show first, for a link that names one. */
	initialCandidateKey?: string;
	/** Where the builder came from. Set, the page says why it is there, for a cold arrival. */
	arrivedFrom?: 'inbox' | 'slack' | 'quality';
	/** One sentence on what the numbers say, for "What we found". */
	found?: string;
}>();

const emit = defineEmits<{
	back: [];
}>();

const i18n = useI18n();
const sidePane = useAgentRunSidePane();
const toast = useToast();
const comparisonsStore = useAgentComparisonsStore();
const sessionsStore = useAgentSessionsStore();

const projectId = computed(() => props.projectId);
const agentId = computed(() => props.agentId);
const comparisonId = computed(() => props.comparisonId);

const report = computed(() => comparisonsStore.reports[comparisonId.value]);
const isRunning = computed(
	() => report.value?.status === 'queued' || report.value?.status === 'running',
);
const cancelling = ref(false);

const shortModel = (model: string) => model.split('/').pop() ?? model;

const baseline = computed(() => {
	const models = report.value?.models ?? [];
	return models.find((model) => model.isBaseline) ?? models[0];
});
const candidates = computed(() =>
	(report.value?.models ?? []).filter((model) => model.modelKey !== baseline.value?.modelKey),
);
const chosenKey = ref<string | undefined>(props.initialCandidateKey);
const candidate = computed(
	() => candidates.value.find((model) => model.modelKey === chosenKey.value) ?? candidates.value[0],
);
const candidateOptions = computed(() =>
	candidates.value.map((model) => ({ value: model.modelKey, label: shortModel(model.model) })),
);
const modelKeys = computed(() =>
	[baseline.value?.modelKey, candidate.value?.modelKey].filter(
		(key): key is string => key !== undefined,
	),
);
const metrics = computed(() =>
	baseline.value && candidate.value
		? comparisonBlockMetrics(baseline.value, candidate.value, {
				reached: (achieved, runs) =>
					i18n.baseText('agentComparison.block.reached', { interpolate: { achieved, runs } }),
				reachedCaption: i18n.baseText('agentComparison.block.reachedCaption'),
				perConversation: i18n.baseText('agentComparison.block.perConversation'),
				unknown: i18n.baseText('agentComparison.unknown'),
			})
		: [],
);
const settled = ref(false);

/**
 * The builder started a replay on this page. The page of the change stays while it runs. It ends
 * when a read of the report after the replay finds a final status.
 */
const replaying = ref(false);

/**
 * A finished comparison shows the page of the change, and so does a replay that runs. A first run
 * shows its live run tiles.
 */
const showDetail = computed(
	() =>
		(report.value?.status === 'completed' || replaying.value) &&
		baseline.value !== undefined &&
		candidate.value !== undefined &&
		report.value.cases.length > 0,
);
const rows = computed(() =>
	showDetail.value && report.value && baseline.value && candidate.value
		? detailRows(report.value, baseline.value.modelKey, candidate.value.modelKey)
		: [],
);

// The run tiles read the sessions of the runs that go on. The page needs them only for a replay.
const { tiles } = useComparisonRunTiles(
	computed(() => (replaying.value ? report.value : undefined)),
	async (sessionId) =>
		await sessionsStore.getThreadDetail(projectId.value, agentId.value, sessionId),
	toRef(() => modelKeys.value),
);

/** The line kinds of a run that has not ended. */
const LIVE_KINDS: ReadonlySet<AgentRunLineKind> = new Set([
	'waiting',
	'user',
	'agent',
	'thinking',
	'tool',
	'held',
]);

/** The examples where the tried model runs now, each with its current step. */
const lanes = computed<Record<string, DetailLane | undefined>>(() => {
	const key = candidate.value?.modelKey;
	if (!replaying.value || !key || !report.value) return {};
	const result: Record<string, DetailLane | undefined> = {};
	for (const row of report.value.cases) {
		const live = (row.byModel[key] ?? []).some(
			(run) => run.status === 'queued' || run.status === 'running',
		);
		if (!live) continue;
		const tile = tiles.value.find(({ id }) => id === row.originalThreadId);
		const own = tile?.lines.find((line) => line.id === key && line.role === 'agent');
		const base: Pick<AgentRunLineData, 'id' | 'role'> = { id: key, role: 'agent' };
		let line: AgentRunLineData = {
			...base,
			kind: 'waiting',
			text: i18n.baseText('agentRunTile.line.waiting'),
		};
		if (tile?.phase === 'checking') {
			line = { ...base, kind: 'waiting', text: i18n.baseText('agentRunTile.status.checking') };
		} else if (own && LIVE_KINDS.has(own.kind)) {
			line = own;
		}
		result[row.originalThreadId] = { line, startedAt: tile?.startedAt };
	}
	return result;
});

const STATUS_KEYS = {
	queued: 'agentComparison.status.queued',
	running: 'agentComparison.status.running',
	completed: 'agentComparison.status.completed',
	failed: 'agentComparison.status.failed',
	cancelled: 'agentComparison.status.cancelled',
} as const satisfies Record<ModelComparisonStatus, BaseTextKey>;

const FINAL_STATUSES: ReadonlySet<ModelComparisonStatus> = new Set([
	'completed',
	'failed',
	'cancelled',
]);

async function fetchReport() {
	try {
		const loaded = await comparisonsStore.load(projectId.value, agentId.value, comparisonId.value);
		// The server sets the comparison to `running` before the replay request returns, so a final
		// status here means that the replay is over.
		if (replaying.value && FINAL_STATUSES.has(loaded.status)) replaying.value = false;
		return loaded;
	} catch (error) {
		// Polling retries. Only the first failure, with no report on the page, needs a message.
		if (!report.value) toast.showError(error, i18n.baseText('agentComparison.report.loadError'));
		throw error;
	}
}

const polling = useComparisonPolling(fetchReport);
onMounted(() => polling.start());

/** Runs the tried model again on some examples, or on all of them. */
async function replay(goldCaseIds?: string[]) {
	try {
		await comparisonsStore.replay(projectId.value, agentId.value, comparisonId.value, goldCaseIds);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentQuality.detail.replayError'));
		return;
	}
	replaying.value = true;
	// The first poll reads the report at once.
	polling.start();
}

function onReplayRow(row: DetailRow) {
	if (row.goldCaseId) void replay([row.goldCaseId]);
}

async function onCancel() {
	cancelling.value = true;
	try {
		await comparisonsStore.cancel(projectId.value, agentId.value, comparisonId.value);
		await fetchReport();
	} catch (error) {
		toast.showError(error, i18n.baseText('agentComparison.report.cancelError'));
	} finally {
		cancelling.value = false;
	}
}

// What changed is the page title: "Model: <baseline> → <candidate>".
const title = computed(() =>
	baseline.value && candidate.value
		? i18n.baseText('agentQuality.change.model', {
				interpolate: {
					from: shortModel(baseline.value.model),
					to: shortModel(candidate.value.model),
				},
			})
		: i18n.baseText('agentComparison.report.title'),
);

/** A run opens read-only in the side test pane; this page stays where it was. */
function openSession(threadId: string, caseTitle?: string) {
	sidePane.open({ threadId, title: caseTitle ?? title.value });
}
</script>

<template>
	<div :class="$style.page">
		<AgentQualityChangeDetail
			v-if="showDetail && baseline && candidate"
			:title="
				i18n.baseText('agentQuality.detail.title', {
					interpolate: { model: shortModel(candidate.model) },
				})
			"
			:model-from="shortModel(baseline.model)"
			:model-to="shortModel(candidate.model)"
			:found="found ?? ''"
			:rows="rows"
			:lanes="lanes"
			@back="emit('back')"
			@replay="onReplayRow"
			@replay-all="replay()"
			@stop="onCancel"
		/>
		<!-- The builder's way into a detail view and back: the same row as Knowledge › Memory. -->
		<header v-else :class="$style.header">
			<N8nIconButton
				icon="arrow-left"
				variant="ghost"
				size="small"
				:aria-label="i18n.baseText('agentQuality.back')"
				data-test-id="comparison-back"
				@click="emit('back')"
			/>
			<N8nText tag="h3" step="sm" :bold="true" data-test-id="comparison-title">{{
				i18n.baseText('agentComparison.report.compareTitle')
			}}</N8nText>
			<template v-if="report && (isRunning || report.status !== 'completed')">
				<span data-test-id="comparison-status">
					<N8nBadge>{{ i18n.baseText(STATUS_KEYS[report.status]) }}</N8nBadge>
				</span>
				<N8nText
					v-if="isRunning"
					size="small"
					color="text-light"
					data-test-id="comparison-progress"
				>
					{{
						i18n.baseText('agentComparison.report.progress', {
							interpolate: { finished: report.finishedRuns, total: report.totalRuns },
						})
					}}
				</N8nText>
				<N8nButton
					v-if="isRunning"
					variant="outline"
					size="small"
					:loading="cancelling"
					data-test-id="comparison-cancel"
					@click="onCancel"
				>
					{{ i18n.baseText('agentComparison.report.cancel') }}
				</N8nButton>
			</template>
		</header>

		<AgentPanel
			v-if="report && !showDetail"
			:header="title"
			header-visibility="visually-hidden"
			:container-class="$style.body"
		>
			<AgentModelComparisonBlock
				v-if="baseline && candidate"
				:candidate-key="candidate.modelKey"
				:now="shortModel(baseline.model)"
				:trying="shortModel(candidate.model)"
				:metrics="metrics"
				:revealed="settled"
				:candidates="candidateOptions"
				:table="false"
				@update:candidate-key="chosenKey = $event"
			>
				<AgentModelComparisonRunTiles
					v-model:settled="settled"
					:report="report"
					:project-id="projectId"
					:agent-id="agentId"
					:model-keys="modelKeys"
					:metrics="metrics"
					:candidates="candidateOptions"
					:candidate-key="candidate.modelKey"
					@update:candidate-key="chosenKey = $event"
					@open-session="openSession"
				/>
			</AgentModelComparisonBlock>
		</AgentPanel>
		<N8nText v-if="report?.error" color="danger" data-test-id="comparison-error">
			{{
				i18n.baseText('agentComparison.report.error', {
					interpolate: { message: report?.error ?? '' },
				})
			}}
		</N8nText>
		<section
			v-if="report?.skipped.length"
			:class="$style.section"
			data-test-id="comparison-skipped"
		>
			<N8nText bold>{{ i18n.baseText('agentComparison.report.skipped') }}</N8nText>
			<ul :class="$style.skipped">
				<li
					v-for="skipped in report?.skipped"
					:key="skipped.goldCaseId"
					data-test-id="comparison-skipped-case"
				>
					<N8nText size="small" color="text-base">
						{{
							i18n.baseText('agentComparison.report.skippedCase', {
								interpolate: { title: skipped.caseTitle, reason: skipped.reason },
							})
						}}
					</N8nText>
				</li>
			</ul>
		</section>
	</div>
</template>

<style module lang="scss">
.page {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	width: 100%;
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--3xs);
	// The back arrow sits on the content edge, so the row starts where the panel starts.
	margin-inline-start: calc(-1 * var(--spacing--3xs));
}

.body {
	min-width: 0;
}

.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.skipped {
	margin: 0;
	padding-inline-start: var(--spacing--md);
}
</style>
