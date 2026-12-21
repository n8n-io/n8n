<script setup lang="ts">
/**
 * The cases of a comparison as scoreboard rows: one row for each gold case, one result cell for
 * each model, the numbers of the comparison as totals at the end. A click on a finished row, or on
 * one of its cells, opens the replay session read-only in the side pane.
 */
import type { ModelComparisonReport } from '@n8n/api-types';
import { useI18n } from '@n8n/i18n';
import { computed, toRef, watch } from 'vue';

import AgentModelPicker from '@/features/agents/components/AgentModelPicker.vue';
import type {
	ComparisonCandidate,
	ComparisonMetric,
} from '@/features/agents/components/AgentModelComparisonBlock.vue';
import AgentRunRows from '@/features/agents/components/runs/AgentRunRows.vue';
import type {
	RunRow,
	RunRowCell,
	RunRowsColumn,
} from '@/features/agents/components/runs/agentRunRows.types';
import { useAgentSessionsStore } from '@/features/agents/agentSessions.store';
import {
	totalsFromMetrics,
	useComparisonRunRows,
} from '@/features/agents/composables/useComparisonRunRows';
import { useComparisonRunTiles } from '@/features/agents/composables/useComparisonRunTiles';

const props = withDefaults(
	defineProps<{
		report: ModelComparisonReport;
		projectId: string;
		agentId: string;
		/** The models to show, baseline first. */
		modelKeys?: string[];
		metrics?: ComparisonMetric[];
		/** Show the totals. They wait for this as well as for every row. */
		revealTotals?: boolean;
		/** With more than one, the "Trying" header is a menu that picks one. */
		candidates?: ComparisonCandidate[];
		candidateKey?: string;
		/** Said once after the progress, for example where a playback comes from. */
		note?: string;
	}>(),
	{
		modelKeys: undefined,
		metrics: () => [],
		revealTotals: true,
		candidates: () => [],
		candidateKey: undefined,
		note: undefined,
	},
);

const emit = defineEmits<{
	'open-session': [sessionId: string, title: string];
	'update:candidateKey': [value: string];
}>();

/** Every row has finished: the parent reveals the numbers. */
const settled = defineModel<boolean>('settled', { default: false });

const i18n = useI18n();
const sessionsStore = useAgentSessionsStore();

const { tiles, settled: allSettled } = useComparisonRunTiles(
	toRef(props, 'report'),
	async (sessionId) =>
		await sessionsStore.getThreadDetail(props.projectId, props.agentId, sessionId),
	toRef(props, 'modelKeys'),
);

watch(
	allSettled,
	(value) => {
		settled.value = value;
	},
	{ immediate: true },
);

const shortModel = (model: string) => model.split('/').pop() ?? model;

const columns = computed((): RunRowsColumn[] => {
	const keys = props.modelKeys ?? props.report.models.map((model) => model.modelKey);
	return keys.flatMap((key, index) => {
		const model = props.report.models.find((entry) => entry.modelKey === key);
		if (!model) return [];
		return [
			{
				id: key,
				label: i18n.baseText(index === 0 ? 'agentRunRows.now' : 'agentRunRows.trying'),
				model: shortModel(model.model),
			},
		];
	});
});

const { rows } = useComparisonRunRows(tiles, columns);

const totals = computed(() => {
	const [now, trying] = columns.value;
	if (!now || !trying) return [];
	return totalsFromMetrics(props.metrics, now.id, trying.id, (key) => i18n.baseText(key));
});

function onOpen(row: RunRow, cell: RunRowCell) {
	if (cell.sessionId) emit('open-session', cell.sessionId, row.goal);
}
</script>

<template>
	<div data-test-id="comparison-run-tiles">
		<AgentRunRows
			:title="i18n.baseText('agentRunRows.modelChange')"
			:columns="columns"
			:rows="rows"
			:totals="totals"
			:reveal-totals="settled && revealTotals"
			:first-column-label="i18n.baseText('agentRunRows.example')"
			:note="note"
			:done-label="
				i18n.baseText('agentRunRows.triedOn', {
					adjustToNumber: rows.length,
					interpolate: { count: String(rows.length) },
				})
			"
			@open="onOpen"
		>
			<template #column-head="{ column }">
				<AgentModelPicker
					v-if="column.id !== columns[0]?.id && candidates.length > 1"
					:options="candidates"
					:model-value="candidateKey"
					prefix=""
					compact
					@update:model-value="emit('update:candidateKey', $event)"
				/>
				<span v-else :class="$style.chip" :title="column.model">{{ column.model }}</span>
			</template>
		</AgentRunRows>
	</div>
</template>

<style module lang="scss">
// The same model name as the scoreboard header, so a replaced slot keeps its look.
.chip {
	display: block;
	max-width: 100%;
	overflow: hidden;
	color: var(--text-color--subtle);
	font-size: var(--font-size--xs);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--xl);
	text-overflow: ellipsis;
	white-space: nowrap;
}
</style>
