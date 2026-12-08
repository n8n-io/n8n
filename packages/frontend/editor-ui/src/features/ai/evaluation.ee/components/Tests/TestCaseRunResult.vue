<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { N8nSpinner, N8nIcon, N8nText } from '@n8n/design-system';

import { useEvaluationsWizardSidepanelStore } from '../../wizardSidepanel.store';
import { useEvaluationStore } from '../../evaluation.store';
import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { CANNED_METRICS, cannedMetricLabelKey, getErrorBaseKey } from '../../evaluation.constants';
import {
	casePassed,
	extractCaseAnswer,
	formatDuration,
	formatMetricRawScore,
	formatMetricValue,
	formatShortDateTime,
	formatTokens,
	getMetricCategory,
	getOperationalMetricEntries,
	getUserDefinedMetricNames,
} from '../../evaluation.utils';
import type { TestCaseExecutionRecord, TestRunRecord } from '../../evaluation.api';

const TERMINAL_CASE_STATUSES = ['success', 'error', 'warning', 'cancelled'];

// Labels for the operational metrics shown as gray text under the results.
const OPERATIONAL_LABEL: Record<string, BaseTextKey> = {
	promptTokens: 'evaluations.tests.results.metric.promptTokens',
	completionTokens: 'evaluations.tests.results.metric.completionTokens',
	totalTokens: 'evaluations.tests.results.metric.totalTokens',
	executionTime: 'evaluations.tests.results.metric.executionTime',
};

const props = withDefaults(
	defineProps<{
		index: number;
		// Which run to render. Omitted on the overview cards → the workflow's newest
		// run. The detail view pins a specific run so a later, unrelated run landing
		// (e.g. a "Run all") can't silently swap in.
		runId?: string | null;
		// Show the full output (Output label, answer text, operational metrics).
		expanded?: boolean;
		// Draw a full-bleed top separator — used when embedded below a card's title.
		separated?: boolean;
	}>(),
	{ runId: null, expanded: false, separated: false },
);

const locale = useI18n();
const wizardStore = useEvaluationsWizardSidepanelStore();
const evaluationStore = useEvaluationStore();
const executionsStore = useExecutionsStore();
const workflowDocumentStore = injectWorkflowDocumentStore();

// Runs for this workflow, oldest first — used to derive a stable run number.
const workflowRuns = computed<TestRunRecord[]>(() => {
	const workflowId = workflowDocumentStore.value?.workflowId;
	if (!workflowId) return [];
	return [...(evaluationStore.testRunsByWorkflowId[workflowId] ?? [])].sort(
		(a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
	);
});

// The run this card renders: the pinned one in the detail view, else the newest.
const targetRun = computed<TestRunRecord | undefined>(() =>
	props.runId !== null
		? workflowRuns.value.find((r) => r.id === props.runId)
		: workflowRuns.value[workflowRuns.value.length - 1],
);

// 1-based position of the shown run among all runs — its "Run #N".
const runNumber = computed(() => {
	const id = targetRun.value?.id;
	if (!id) return 0;
	return workflowRuns.value.findIndex((r) => r.id === id) + 1;
});

const runDateLabel = computed(() => {
	const run = targetRun.value;
	if (!run) return '';
	return formatShortDateTime(run.runAt ?? run.createdAt);
});

// This row's case execution within the shown run.
const caseExecution = computed<TestCaseExecutionRecord | undefined>(() => {
	const runId = targetRun.value?.id;
	if (!runId) return undefined;
	return Object.values(evaluationStore.testCaseExecutionsById ?? {}).find(
		(c) => c.testRunId === runId && (c.runIndex ?? 0) === props.index,
	);
});

// A run is in progress for this case until its execution reaches a terminal
// status (or, before it's seeded, while the run itself is new/running).
const isRunning = computed(() => {
	const run = targetRun.value;
	if (!run) return false;
	if (!['new', 'running'].includes(run.status)) return false;
	const status = caseExecution.value?.status;
	return !status || !TERMINAL_CASE_STATUSES.includes(status);
});

const hasResult = computed(
	() =>
		Boolean(caseExecution.value && TERMINAL_CASE_STATUSES.includes(caseExecution.value.status)) &&
		!isRunning.value,
);

const runPassed = computed(() => caseExecution.value?.status === 'success');

// A terminal case that didn't pass — we surface why beneath the run label.
const runFailed = computed(() => hasResult.value && !runPassed.value);

type MetricBadge = { key: string; label: string; text: string; passed: boolean };

// Per-check score badges for this case (excludes token/time metrics).
const metricBadges = computed<MetricBadge[]>(() => {
	const metrics = caseExecution.value?.metrics;
	if (!metrics) return [];
	return getUserDefinedMetricNames(metrics).map((key) => {
		const value = metrics[key];
		const canned = CANNED_METRICS.find((m) => m.key === key);
		const label = canned ? locale.baseText(cannedMetricLabelKey(canned)) : key;
		const category = getMetricCategory(key);
		if (category === 'aiBased') {
			// AI judges grade 1–5; ≥3/5 reads as "acceptable" for the at-a-glance
			// badge colour. No other surface renders AI pass/fail, so this
			// card-local threshold can't disagree with one.
			return { key, label, text: formatMetricRawScore(value, { category }), passed: value >= 3 };
		}
		// Deterministic checks pass only on a perfect score, via the shared
		// `casePassed` — so a case can't read "pass" here yet "fail" on the run
		// detail / wizard, which use the same helper.
		return {
			key,
			label,
			text: formatMetricValue(value, {
				key,
				category,
				scale: targetRun.value?.metricScales?.[key],
			}),
			passed: casePassed(value),
		};
	});
});

// Operational metrics (tokens, time) — plain gray text, no percentages.
const operationalMetrics = computed<Array<{ key: string; label: string; text: string }>>(() => {
	return getOperationalMetricEntries(caseExecution.value?.metrics).map(({ key, value }) => {
		const label = OPERATIONAL_LABEL[key] ? locale.baseText(OPERATIONAL_LABEL[key]) : key;
		const text =
			key === 'executionTime' ? formatDuration(value) : formatTokens(value, { withUnit: false });
		return { key, label, text };
	});
});

// The node under test whose output is the case's answer.
const endNodeName = computed(() => wizardStore.answerNodeName);

// The compiled config run has no setOutputs node, so `caseExecution.outputs` is
// empty; the real answer is the end node's output in the run. Fetch the full
// execution lazily (the output only renders when expanded) and extract from it.
const caseExecutionData = ref<IExecutionResponse | null>(null);

async function loadCaseExecution(executionId: string) {
	try {
		caseExecutionData.value = (await executionsStore.fetchExecution(executionId)) ?? null;
	} catch (error) {
		console.warn('[TestCaseRunResult] failed to load case execution', error);
	}
}

// Load the full execution when the output is shown (expanded) or when the case
// failed (so its error message is shown without needing to expand).
watch(
	[() => props.expanded, runFailed, () => caseExecution.value?.executionId],
	([isExpanded, failed, executionId]) => {
		if (!executionId || (!isExpanded && !failed)) return;
		if (caseExecutionData.value?.id === executionId) return;
		void loadCaseExecution(executionId);
	},
	{ immediate: true },
);

const outputText = computed(() =>
	extractCaseAnswer(caseExecutionData.value, endNodeName.value, caseExecution.value?.outputs),
);

// Why the run failed: the workflow's own error message when available, else the
// mapped error-code message, else a generic fallback.
const failureReason = computed(() => {
	if (!runFailed.value) return '';
	const executionError = caseExecutionData.value?.data?.resultData?.error?.message;
	if (executionError) return executionError;
	const errorKey = getErrorBaseKey(caseExecution.value?.errorCode);
	if (errorKey && locale.exists(errorKey)) {
		return locale.baseText(errorKey, { interpolate: { link: '' } }).trim();
	}
	return locale.baseText('evaluations.tests.results.runFailed');
});
</script>

<template>
	<!-- Running -->
	<div
		v-if="isRunning"
		:class="[$style.runSection, { [$style.separated]: separated }]"
		:data-test-id="`tests-result-running-${index}`"
	>
		<div :class="$style.runLine">
			<N8nSpinner type="dots" size="small" style="color: var(--text-color--subtler)" />
			<N8nText size="small" color="text-light">
				{{ locale.baseText('evaluations.tests.results.running') }}
			</N8nText>
		</div>
	</div>

	<!-- Latest run result -->
	<div
		v-else-if="hasResult"
		:class="[$style.runSection, { [$style.separated]: separated }]"
		:data-test-id="`tests-result-result-${index}`"
	>
		<div :class="$style.runLine">
			<N8nIcon
				:icon="runPassed ? 'check' : 'x'"
				size="small"
				:color="runPassed ? 'success' : 'danger'"
			/>
			<N8nText size="small" :color="runPassed ? 'success' : 'danger'">
				{{
					locale.baseText('evaluations.tests.results.runLabel', {
						interpolate: { number: String(runNumber), date: runDateLabel },
					})
				}}
			</N8nText>
		</div>

		<!-- Failure reason (shown for a failed run, collapsed or expanded) -->
		<N8nText
			v-if="runFailed && failureReason"
			size="small"
			color="danger"
			:class="$style.failureReason"
			:data-test-id="`tests-result-error-${index}`"
		>
			{{ failureReason }}
		</N8nText>

		<template v-if="expanded">
			<N8nText size="small" color="text-light">
				{{ locale.baseText('evaluations.tests.detail.output') }}
			</N8nText>
		</template>

		<div :class="$style.badges">
			<span
				v-for="badge in metricBadges"
				:key="badge.key"
				:class="[$style.badge, badge.passed ? $style.badgePass : $style.badgeFail]"
				:data-test-id="`tests-result-badge-${index}-${badge.key}`"
			>
				{{ badge.label }} <strong>{{ badge.text }}</strong>
			</span>
		</div>

		<N8nText v-if="expanded && outputText" size="small" color="text-dark" :class="$style.output">
			{{ outputText }}
		</N8nText>

		<!-- Operational metrics: gray text, only when expanded, no percentages -->
		<div
			v-if="expanded && operationalMetrics.length > 0"
			:class="$style.operational"
			:data-test-id="`tests-result-operational-${index}`"
		>
			<N8nText v-for="m in operationalMetrics" :key="m.key" size="xsmall" color="text-light">
				{{ m.label }} {{ m.text }}
			</N8nText>
		</div>
	</div>
</template>

<style module lang="scss">
.runSection {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

// Full-bleed top border separates the run result from the title/definition
// above it (used when embedded in a card whose padding is `--spacing--md`).
.separated {
	border-top: var(--border);
	margin: 0 calc(-1 * var(--spacing--md));
	padding: var(--spacing--sm) var(--spacing--md) 0;
}

.runLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.badges {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.badge {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	padding: var(--spacing--4xs) var(--spacing--2xs);
	border-radius: var(--radius--sm);
	font-size: var(--font-size--2xs);
}

.badgePass {
	background-color: var(--color--success--accent--subtler, #e9f7ef);
	color: var(--color--success--accent--strong, #1a8d4a);
}

.badgeFail {
	background-color: var(--color--danger--accent--subtler, #fdecea);
	color: var(--color--danger--accent--strong, #b3261e);
}

.output {
	white-space: pre-wrap;
	word-break: break-word;
}

.failureReason {
	white-space: pre-wrap;
	word-break: break-word;
}

.operational {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs) var(--spacing--sm);
	margin-top: var(--spacing--3xs);
}
</style>
