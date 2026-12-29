<script setup lang="ts">
/**
 * The table of the Improve tab: one plain row per model, with the metrics as columns. The current
 * model comes first and is the base of every change. Then our suggestion, then the models you test.
 *
 * A row does not expand. A click on a row opens the page of the model. The actions of a row
 * (Apply to draft, Undo) are in its menu. An applied row says so in its label cell.
 *
 * Our suggestion carries a tag with a sparkle, not a tint. `wins` marks the best value of a metric
 * with a quiet weight.
 */
import {
	N8nDropdownMenu,
	N8nIcon,
	N8nIconButton,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { formatPointsChange } from '@/features/agents/utils/comparison-format';
import {
	formatChatCost,
	formatChatTime,
	type LandingDelta,
	type LandingMetricId,
	type LandingValue,
	type ModelCell,
} from '@/features/agents/utils/improve-landing';

export interface AddModelOption {
	value: string;
	label: string;
}

export interface ModelTableRow {
	id: string;
	/** `now` is the current model: it has no page and no menu. */
	kind: 'now' | 'model';
	/** `suggestion` marks our suggestion: a tag with a sparkle. */
	tone?: 'suggestion';
	/** A short tag next to the model, such as "Suggested". */
	tag?: string;
	/** The model, or the role of the row when there is no model. */
	label: string;
	/** The model, when the label is a role. */
	model?: string;
	/** Empty while the model still runs on the examples. */
	cells: ModelCell[];
	/** The metrics where this row has the best value. Their values carry a quiet weight. */
	wins?: LandingMetricId[];
	/** One sentence on the switch, for the suggestion and the page of the model. */
	summary?: string;
	/** The row has a page: a click on the row opens it. */
	openable?: boolean;
	/** The model still runs on the examples: a short note under the name. */
	running?: string;
	/** The comparison failed or was cancelled: its status, as a short note under the name. */
	ended?: string;
	/** The model is applied to the draft. */
	applied?: boolean;
}

const props = defineProps<{
	rows: ModelTableRow[];
	/** The accessible name of the table. */
	tableLabel: string;
	/** The column headers over the card. */
	showHead?: boolean;
	/** The user can change the agent: the row menus show Apply to draft. */
	canApply?: boolean;
}>();

const emit = defineEmits<{
	open: [id: string];
	apply: [id: string];
	undo: [];
}>();

const i18n = useI18n();

const METRICS = [
	{ id: 'goals', key: 'agentImprove.metric.goals' },
	{ id: 'cost', key: 'agentImprove.metric.cost' },
	{ id: 'time', key: 'agentImprove.metric.time' },
] as const;

const canOpen = (row: ModelTableRow) => row.kind === 'model' && Boolean(row.openable) && !row.running;

function menuItems(row: ModelTableRow): Array<DropdownMenuItemProps<string>> {
	if (row.kind !== 'model' || row.running) return [];
	const items: Array<DropdownMenuItemProps<string>> = [];
	if (canOpen(row)) {
		items.push({ id: 'open', label: i18n.baseText('agentImprove.models.details') });
	}
	if (props.canApply && !row.ended) {
		items.push(
			row.applied
				? { id: 'undo', label: i18n.baseText('agentImprove.models.undo') }
				: { id: 'apply', label: i18n.baseText('agentImprove.models.apply') },
		);
	}
	return items;
}

function onMenu(row: ModelTableRow, action: string) {
	if (action === 'open') emit('open', row.id);
	else if (action === 'apply') emit('apply', row.id);
	else if (action === 'undo') emit('undo');
}

function onRowClick(row: ModelTableRow) {
	if (canOpen(row)) emit('open', row.id);
}

/** Each row with one slot per metric column. A slot is empty while the model runs. */
const shown = computed(() =>
	props.rows.map((row) => ({
		...row,
		name: row.model ?? row.label,
		menu: menuItems(row),
		slots: METRICS.map((metric) => ({
			id: metric.id,
			cell: row.cells.find((cell) => cell.id === metric.id),
		})),
	})),
);

function formatValue(value: LandingValue): string {
	if (value.goals) {
		// No graded run: the goals are not known, not zero.
		if (!value.goals.total) return i18n.baseText('agentImprove.value.unknown');
		return i18n.baseText('agentImprove.value.goals', {
			interpolate: { reached: String(value.goals.reached), total: String(value.goals.total) },
		});
	}
	if (value.usd !== undefined) {
		return value.usd === null
			? i18n.baseText('agentImprove.value.unknown')
			: formatChatCost(value.usd);
	}
	if (value.ms !== undefined) {
		return value.ms === null
			? i18n.baseText('agentImprove.value.unknown')
			: formatChatTime(value.ms);
	}
	return '';
}

function formatDelta(delta: LandingDelta | null): string {
	if (!delta) return '';
	switch (delta.kind) {
		case 'percent':
			return i18n.baseText(
				delta.direction === 'down' ? 'agentImprove.delta.down' : 'agentImprove.delta.up',
				{ interpolate: { percent: String(delta.percent) } },
			);
		case 'points':
			return formatPointsChange(i18n, delta.direction === 'down' ? -delta.points : delta.points);
		case 'goals':
			return i18n.baseText(
				delta.direction === 'fewer' ? 'agentImprove.delta.fewer' : 'agentImprove.delta.more',
				{ interpolate: { count: String(delta.count) } },
			);
		case 'same':
			return i18n.baseText('agentImprove.delta.same');
	}
}
</script>

<template>
	<div :class="$style.wrap">
		<div
			:class="$style.table"
			role="table"
			:aria-label="tableLabel"
			data-test-id="agent-improve-model-table"
		>
			<div v-if="showHead" role="row" :class="[$style.row, $style.headRow]">
				<N8nText role="columnheader" step="2xs" color="text-light" :class="$style.head">{{
					i18n.baseText('agentImprove.models.col.model')
				}}</N8nText>
				<N8nText
					v-for="metric in METRICS"
					:key="metric.id"
					role="columnheader"
					step="2xs"
					color="text-light"
					:class="$style.head"
					>{{ i18n.baseText(metric.key) }}</N8nText
				>
				<span role="columnheader" :class="$style.head" />
			</div>

			<div role="rowgroup" :class="$style.card">
				<div
					v-for="row in shown"
					:key="row.id"
					role="row"
					:class="[$style.row, $style.modelRow, { [$style.openable]: canOpen(row) }]"
					:data-test-id="`agent-improve-model-${row.id}`"
					:data-kind="row.kind"
					:data-tone="row.tone"
					@click="onRowClick(row)"
				>
					<span
						role="rowheader"
						:class="[$style.cell, $style.labelCell]"
						data-test-id="agent-improve-model-row"
					>
						<span :class="$style.labelLine">
							<!-- The name is the button of the row, so Tab and Enter open the page. -->
							<button
								v-if="canOpen(row)"
								type="button"
								:class="$style.nameButton"
								:aria-label="
									i18n.baseText('agentImprove.models.detailsLabel', {
										interpolate: { model: row.name },
									})
								"
								data-test-id="agent-improve-model-open"
								@click.stop="emit('open', row.id)"
							>
								<N8nText step="sm" color="text-dark" data-test-id="agent-improve-model-label">{{
									row.name
								}}</N8nText>
							</button>
							<N8nText v-else step="sm" color="text-dark" data-test-id="agent-improve-model-label">{{
								row.name
							}}</N8nText>
							<span
								v-if="row.kind === 'now'"
								:class="[$style.tag, $style.tagCurrent]"
								data-test-id="agent-improve-model-tag"
								>{{ row.label }}</span
							>
							<span
								v-else-if="row.tag"
								:class="[$style.tag, $style.tagSuggested]"
								data-test-id="agent-improve-model-tag"
							>
								<N8nIcon v-if="row.tone === 'suggestion'" icon="sparkles" :size="12" />
								{{ row.tag }}
							</span>
						</span>
						<N8nText
							v-if="row.applied"
							step="xs"
							color="success"
							data-test-id="agent-improve-model-summary"
							>{{ i18n.baseText('agentImprove.models.appliedShort') }}</N8nText
						>
						<N8nText
							v-if="row.running"
							step="xs"
							color="text-light"
							data-test-id="agent-improve-model-running"
							>{{ row.running }}</N8nText
						>
						<N8nText
							v-if="row.ended"
							step="xs"
							color="danger"
							data-test-id="agent-improve-model-ended"
							>{{ row.ended }}</N8nText
						>
					</span>
					<span
						v-for="slot in row.slots"
						:key="slot.id"
						role="cell"
						:class="$style.cell"
						:data-metric="slot.id"
					>
						<span v-if="slot.cell" :class="$style.stack">
							<N8nText
								step="sm"
								color="text-dark"
								:class="[$style.number, { [$style.win]: row.wins?.includes(slot.cell.id) }]"
								:data-win="row.wins?.includes(slot.cell.id) ? 'true' : undefined"
								data-test-id="agent-improve-model-value"
								>{{ formatValue(slot.cell.value) }}</N8nText
							>
							<N8nText
								v-if="slot.cell.delta"
								step="2xs"
								:class="[$style.number, $style[slot.cell.tone]]"
								data-test-id="agent-improve-model-delta"
								>{{ formatDelta(slot.cell.delta) }}</N8nText
							>
						</span>
					</span>
					<span role="cell" :class="[$style.cell, $style.endCell]" @click.stop>
						<N8nDropdownMenu
							v-if="row.menu.length"
							:items="row.menu"
							placement="bottom-end"
							data-test-id="agent-improve-model-menu"
							@select="onMenu(row, $event)"
						>
							<template #trigger>
								<N8nIconButton
									icon="ellipsis"
									variant="ghost"
									size="small"
									:aria-label="
										i18n.baseText('agentImprove.models.menuLabel', {
											interpolate: { model: row.name },
										})
									"
									data-test-id="agent-improve-model-menu-trigger"
								/>
							</template>
						</N8nDropdownMenu>
						<N8nIcon
							v-if="canOpen(row)"
							icon="chevron-right"
							:size="16"
							:class="$style.chevron"
							aria-hidden="true"
						/>
					</span>
				</div>
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
$row-line: var(--border-width) solid var(--border-color--subtle);

// The table sizes to the panel, so the label column gives way first in a narrow panel.
.wrap {
	container: improve-models / inline-size;
}

.table {
	--improve-models--columns: minmax(10rem, 1.8fr) repeat(3, minmax(0, 1fr)) 4.5rem;

	display: grid;
	grid-template-columns: var(--improve-models--columns);
}

.card,
.row {
	display: grid;
	grid-column: 1 / -1;
	grid-template-columns: subgrid;
}

// One white card, as the Sessions list.
.card {
	overflow: hidden;
	border-radius: calc(var(--radius) + var(--spacing--5xs));
	outline: var(--border);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--xs);
}

.row {
	align-items: center;
}

.head {
	padding: var(--spacing--2xs) var(--spacing--xs);

	&:first-child {
		padding-inline-start: var(--spacing--sm);
	}
}

.modelRow {
	min-height: var(--height--3xl);

	& + & {
		border-top: $row-line;
	}
}

// A quiet hover: the background only, and the chevron comes forward.
.openable {
	cursor: pointer;
	transition: background-color var(--duration--snappy) ease;

	@media (hover: hover) and (pointer: fine) {
		&:hover {
			background-color: var(--background--hover);
		}

		&:hover .chevron {
			color: var(--icon-color);
		}
	}

	&:has(.nameButton:focus-visible) {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.cell {
	display: flex;
	align-items: center;
	min-width: 0;
	padding: var(--spacing--sm) var(--spacing--xs);
}

.labelCell {
	padding-inline-start: var(--spacing--sm);
	flex-direction: column;
	align-items: flex-start;
	justify-content: center;
	gap: var(--spacing--4xs);
}

.labelLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;
}

.nameButton {
	padding: 0;
	border: none;
	background: none;
	font: inherit;
	text-align: start;
	cursor: pointer;

	&:focus-visible {
		outline: none;
	}
}

.tag {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--5xs);
	padding: 0 var(--spacing--3xs);
	border-radius: var(--radius--sm);
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--xl);
	white-space: nowrap;
}

.tagCurrent {
	background-color: var(--background--subtle);
	color: var(--text-color--subtle);
	box-shadow: inset 0 0 0 var(--border-width) var(--border-color--subtle);
}

.tagSuggested {
	background-color: color-mix(in srgb, var(--assistant--color--highlight-1) 14%, transparent);
	color: var(--text-color);
}

.endCell {
	justify-content: flex-end;
	gap: var(--spacing--4xs);
	padding-inline-end: var(--spacing--xs);
}

.chevron {
	color: var(--icon-color--subtle);
	transition: color var(--duration--snappy) ease;
}

.stack {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.number {
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}

// The best value of a metric: a quiet weight, no color or badge.
.win {
	font-weight: var(--font-weight--bold);
}

.better {
	color: var(--text-color--success);
}

.worse {
	color: var(--text-color--danger);
}

.same {
	color: var(--text-color--subtle);
}

@media (prefers-reduced-motion: reduce) {
	.openable,
	.chevron {
		transition: none;
	}
}

@container improve-models (width < 34rem) {
	.table {
		--improve-models--columns: minmax(7rem, 1.2fr) repeat(3, minmax(0, 1fr)) 3.5rem;
	}

	.cell {
		padding-inline: var(--spacing--4xs);
	}
}
</style>
