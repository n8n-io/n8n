<script setup lang="ts">
/**
 * DESIGN PREVIEW ONLY. NOT CONNECTED TO THE BACKEND. See `utils/quality-checked-models.ts` for
 * the note to the backend team and the dev toggle.
 *
 * The models that a background check tried and that did not beat now: a collapsed, dimmed group at
 * the bottom of the table. It opens to dimmed rows with the same columns, each with a re-run button.
 */
import { N8nIcon, N8nIconButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import {
	formatChatCost,
	formatChatTime,
	modelCells,
	type ModelCell,
} from '@/features/agents/utils/quality-landing';
import { CHECKED_MODELS_MOCK } from '@/features/agents/utils/quality-checked-models';

const i18n = useI18n();
const open = ref(false);

const rows = computed(() =>
	CHECKED_MODELS_MOCK.map((row) => ({ ...row, cells: modelCells(row.numbers, row.now) })),
);

function valueOf(cell: ModelCell): string {
	const { value } = cell;
	if (value.goals) {
		return i18n.baseText('agentQuality.landing.goals', {
			interpolate: { reached: String(value.goals.reached), total: String(value.goals.total) },
		});
	}
	if (value.usd !== undefined) return formatChatCost(value.usd);
	if (value.ms !== undefined) return formatChatTime(value.ms);
	return i18n.baseText('agentQuality.landing.unknown');
}
</script>

<template>
	<div :class="$style.group" data-test-id="agent-quality-checked-models">
		<button
			type="button"
			:class="$style.toggle"
			:aria-expanded="open"
			data-test-id="agent-quality-checked-toggle"
			@click="open = !open"
		>
			<N8nIcon :icon="open ? 'chevron-down' : 'chevron-right'" size="small" />
			<N8nText step="sm" color="text-light">{{
				i18n.baseText('agentQuality.models.checked', {
					adjustToNumber: rows.length,
					interpolate: { count: String(rows.length) },
				})
			}}</N8nText>
		</button>
		<template v-if="open">
			<div v-for="row in rows" :key="row.id" :class="$style.row" role="row">
				<span role="rowheader" :class="[$style.cell, $style.label]">
					<N8nText step="xs" color="text-light">{{ row.model }}</N8nText>
				</span>
				<span
					v-for="(cell, index) in row.cells"
					:key="cell.id"
					role="cell"
					:class="$style.cell"
				>
					<N8nText step="sm" color="text-light" :class="$style.number">{{
						valueOf(cell)
					}}</N8nText>
					<N8nIconButton
						v-if="index === row.cells.length - 1"
						variant="ghost"
						size="small"
						icon="refresh-cw"
						:class="$style.rerun"
						:aria-label="
							i18n.baseText('agentQuality.models.rerun', { interpolate: { model: row.model } })
						"
					/>
				</span>
			</div>
		</template>
	</div>
</template>

<style module lang="scss">
.group,
.row {
	display: grid;
	grid-column: 1 / -1;
	grid-template-columns: subgrid;
}

.group {
	border-top: var(--border-width) solid var(--border-color--subtle);
	background-color: var(--background--subtle);
}

.toggle {
	display: flex;
	grid-column: 1 / -1;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--2xl);
	padding: var(--spacing--2xs) var(--spacing--sm);
	border: none;
	background: none;
	color: var(--text-color--subtle);
	font: inherit;
	cursor: pointer;

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.row {
	align-items: center;
	opacity: 0.6;
	border-top: var(--border-width) solid var(--border-color--subtle);
}

.cell {
	display: flex;
	align-items: center;
	min-width: 0;
	padding: var(--spacing--2xs) var(--spacing--xs);
}

.label {
	padding-inline-start: var(--spacing--sm);
}

.number {
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

.rerun {
	margin-inline-start: auto;
}
</style>
