<script setup lang="ts">
/**
 * The cases of a comparison: one row for each case, one column for each model, one mark for each
 * repeat. A mark shows the verdict of the goal check, or the status of a run that has none. A run
 * that has a replayed session opens it.
 */
import type {
	ModelAggregate,
	ModelComparisonCaseRow,
	ModelComparisonCaseRun,
} from '@n8n/api-types';
import { N8nButton, N8nIcon, N8nTableBase, type IconName } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';

const props = defineProps<{
	cases: ModelComparisonCaseRow[];
	models: ModelAggregate[];
}>();

const emit = defineEmits<{ 'open-session': [sessionId: string] }>();

const i18n = useI18n();

type Result =
	| 'achieved'
	| 'not_achieved'
	| 'inconclusive'
	| 'failed'
	| 'queued'
	| 'running'
	| 'cancelled';

const RESULT_ICONS: Record<
	Result,
	{ icon: IconName; color: 'success' | 'danger' | 'warning' | 'text-light' }
> = {
	achieved: { icon: 'circle-check', color: 'success' },
	not_achieved: { icon: 'circle-x', color: 'danger' },
	inconclusive: { icon: 'circle-help', color: 'warning' },
	failed: { icon: 'circle-alert', color: 'danger' },
	queued: { icon: 'circle-ellipsis', color: 'text-light' },
	running: { icon: 'circle-ellipsis', color: 'text-light' },
	cancelled: { icon: 'circle-minus', color: 'text-light' },
};

const RESULT_LABEL_KEYS = {
	achieved: 'agentComparison.result.achieved',
	not_achieved: 'agentComparison.result.not_achieved',
	inconclusive: 'agentComparison.result.inconclusive',
	failed: 'agentComparison.result.failed',
	queued: 'agentComparison.result.queued',
	running: 'agentComparison.result.running',
	cancelled: 'agentComparison.result.cancelled',
} as const satisfies Record<Result, BaseTextKey>;

/** A completed run with no verdict is a run that the goal check did not grade. */
function resultOf(run: ModelComparisonCaseRun): Result {
	return run.status === 'completed' ? (run.verdict ?? 'inconclusive') : run.status;
}
</script>

<template>
	<N8nTableBase :class="$style.table">
		<thead>
			<tr>
				<th>{{ i18n.baseText('agentComparison.cases.case') }}</th>
				<th v-for="model in props.models" :key="model.modelKey">{{ model.model }}</th>
			</tr>
		</thead>
		<tbody>
			<tr v-for="row in props.cases" :key="row.originalThreadId" data-test-id="comparison-case-row">
				<td :class="$style.title">
					{{ row.caseTitle || i18n.baseText('agentComparison.cases.hiddenCase') }}
				</td>
				<td v-for="model in props.models" :key="model.modelKey">
					<div :class="$style.runs">
						<span
							v-for="run in row.byModel[model.modelKey] ?? []"
							:key="run.runId"
							data-test-id="comparison-run"
							:data-run-id="run.runId"
							:data-result="resultOf(run)"
							:title="i18n.baseText(RESULT_LABEL_KEYS[resultOf(run)])"
						>
							<N8nButton
								v-if="run.sessionId"
								variant="ghost"
								size="xsmall"
								icon-only
								:aria-label="
									i18n.baseText('agentComparison.cases.openReplay', {
										interpolate: { model: model.model, number: run.repeatIndex + 1 },
									})
								"
								@click="emit('open-session', run.sessionId)"
							>
								<N8nIcon
									:icon="RESULT_ICONS[resultOf(run)].icon"
									:color="RESULT_ICONS[resultOf(run)].color"
								/>
							</N8nButton>
							<N8nIcon
								v-else
								:icon="RESULT_ICONS[resultOf(run)].icon"
								:color="RESULT_ICONS[resultOf(run)].color"
							/>
						</span>
					</div>
				</td>
			</tr>
		</tbody>
	</N8nTableBase>
</template>

<style module lang="scss">
.table {
	width: 100%;
	font-size: var(--font-size--sm);

	th {
		padding: var(--spacing--2xs) var(--spacing--xs);
		color: var(--text-color--subtler);
		font-weight: var(--font-weight--medium);
		text-align: left;
	}

	td {
		padding: var(--spacing--2xs) var(--spacing--xs);
		border-top: var(--border);
		vertical-align: middle;
	}
}

.title {
	max-width: 24rem;
	color: var(--text-color);
}

.runs {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--4xs);
}
</style>
