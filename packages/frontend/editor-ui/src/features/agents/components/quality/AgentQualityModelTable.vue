<script setup lang="ts">
/**
 * The one card of model rows on the Quality tab, with the metrics as columns: now on top, then the
 * models that beat now (with a "Better" tag), then the other models the builder tested. A quiet
 * "Try a new model" row ends the card. It adds a pending row whose first cell is the model picker
 * (the `picker` slot).
 *
 * The first column carries the role of a row in bold, with the model under it in secondary text.
 * Each cell shows the value and, under it, how it moved against now. `wins` marks the best value
 * of a metric with a quiet weight.
 *
 * The model rows are one radio group (`radioName`): a click on a row, or the arrow
 * keys, select it. The selected row grows a taller second line: a sentence on the switch, View
 * details and Apply to draft. A selected row takes a light grey tint. A row applied to the draft
 * keeps its second line, with Undo.
 */
import { N8nBadge, N8nButton, N8nIcon, N8nIconButton, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import AgentRunTile from '@/features/agents/components/runs/AgentRunTile.vue';
import type {
	AgentRunLineData,
	AgentRunPhase,
} from '@/features/agents/components/runs/agentRunTile.types';
import {
	formatChatCost,
	formatChatTime,
	type LandingDelta,
	type LandingMetricId,
	type LandingValue,
	type ModelCell,
} from '@/features/agents/utils/quality-landing';

export interface ModelTableRow {
	id: string;
	/**
	 * Only a `model` row can be selected. A `pending` row shows the model picker in its first cell,
	 * until the builder picks a model.
	 */
	kind: 'now' | 'model' | 'pending';
	/** The role of the row, in bold: "Now", or the model name. */
	label: string;
	/** The model, in secondary text under the label. */
	model?: string;
	/** Empty while the model still replays its examples. */
	cells: ModelCell[];
	/** The model beats now on the examples: a "Better" tag next to its name. */
	better?: boolean;
	/** One line across the metric cells instead of values, with an optional action. */
	note?: { text: string; action?: string };
	/** The metrics where this row has the best value. Their values carry a quiet weight. */
	wins?: LandingMetricId[];
	/** One sentence on the switch, on the second line of the selected row. */
	summary?: string;
	/** The model opens the model's page. */
	openable?: boolean;
	removable?: boolean;
	/** The model replays its examples: a short note under the label. */
	running?: string;
	/** The replay could not run: the reason fills the metric cells, with Retry. */
	failed?: string;
	/** The model is applied to the draft: the second line says so, with Undo. */
	applied?: boolean;
	/** DESIGN PREVIEW: "Compare" in the Inbox opened this row. It gets a brief highlight. */
	highlighted?: boolean;
	/** The run tile under the row, while the model replays its examples. */
	run?: {
		open: boolean;
		title: string;
		phase: AgentRunPhase;
		lines: AgentRunLineData[];
		focusLineId?: string;
		startedAt?: number;
	};
}

const props = defineProps<{
	rows: ModelTableRow[];
	selectedId: string;
	/** The name of the radio group that the rows of every card share. */
	radioName: string;
	/** The accessible name of the table. */
	tableLabel: string;
	/** The column headers over the card. */
	showHead?: boolean;
	/** The last row of the card, which adds a pending row. Disabled with a visible reason. */
	addRow?: { label: string; disabledReason?: string };
}>();

const emit = defineEmits<{
	select: [id: string];
	open: [id: string];
	remove: [id: string];
	apply: [];
	undo: [];
	retry: [id: string];
	add: [];
	noteAction: [id: string];
}>();

defineSlots<{
	/** The first cell of the `pending` row: the model picker. */
	picker?: () => unknown;
	/** Rows at the end of the card, before the add row. They span all columns. */
	footer?: () => unknown;
}>();

const i18n = useI18n();

const METRICS = [
	{ id: 'goals', key: 'agentQuality.landing.metric.goals' },
	{ id: 'cost', key: 'agentQuality.landing.metric.cost' },
	{ id: 'time', key: 'agentQuality.landing.metric.time' },
] as const;

const selectable = (row: ModelTableRow) => row.kind === 'model' && !row.running && !row.failed;
const isSelected = (row: ModelTableRow) => selectable(row) && row.id === props.selectedId;
/** A finished model row grows a second line when selected, or while it is applied. */
const hasDetail = (row: ModelTableRow) => selectable(row);
const detailOpen = (row: ModelTableRow) => Boolean(row.applied) || isSelected(row);

function select(row: ModelTableRow) {
	if (selectable(row)) emit('select', row.id);
}

/** Each row with one slot per metric column. A slot is empty while the model replays. */
const withSlots = (row: ModelTableRow) => ({
	...row,
	slots: METRICS.map((metric) => ({
		id: metric.id,
		cell: row.cells.find((cell) => cell.id === metric.id),
	})),
});

const shown = computed(() => props.rows.map(withSlots));

function formatValue(value: LandingValue): string {
	if (value.goals) {
		return i18n.baseText('agentQuality.landing.goals', {
			interpolate: { reached: String(value.goals.reached), total: String(value.goals.total) },
		});
	}
	if (value.unknown) return i18n.baseText('agentQuality.landing.unknown');
	if (value.usd !== undefined) return formatChatCost(value.usd);
	if (value.ms !== undefined) return formatChatTime(value.ms);
	return '';
}

function formatDelta(delta: LandingDelta | null): string {
	if (!delta) return '';
	switch (delta.kind) {
		case 'percent':
			return i18n.baseText(
				delta.direction === 'down' ? 'agentQuality.landing.down' : 'agentQuality.landing.up',
				{ interpolate: { percent: String(delta.percent) } },
			);
		case 'goals':
			return i18n.baseText(
				delta.direction === 'fewer' ? 'agentQuality.landing.fewer' : 'agentQuality.landing.more',
				{ interpolate: { count: String(delta.count) } },
			);
		case 'same':
			return i18n.baseText('agentQuality.landing.same');
	}
}
</script>

<template>
	<div :class="$style.wrap">
		<div
			:class="$style.table"
			role="table"
			:aria-label="tableLabel"
			data-test-id="agent-quality-model-table"
		>
			<div v-if="showHead" role="row" :class="[$style.row, $style.headRow]">
				<span role="columnheader" :class="$style.head" />
				<N8nText
					v-for="metric in METRICS"
					:key="metric.id"
					role="columnheader"
					step="2xs"
					color="text-light"
					:class="$style.head"
					>{{ i18n.baseText(metric.key) }}</N8nText
				>
			</div>

			<TransitionGroup
				tag="div"
				role="rowgroup"
				:class="$style.card"
				:enter-from-class="$style.itemHidden"
				:leave-to-class="$style.itemHidden"
				:enter-active-class="$style.itemEnter"
				:leave-active-class="$style.itemLeave"
			>
				<div
					v-for="row in shown"
					:key="row.id"
					:class="$style.item"
					:data-test-id="`agent-quality-model-${row.id}`"
				>
					<div :class="[$style.clip, { [$style.clipSelected]: isSelected(row) }]">
						<div
							role="row"
							:class="[
								$style.row,
								$style.modelRow,
								{
									[$style.selectable]: selectable(row),
									[$style.selected]: isSelected(row),
									[$style.highlighted]: row.highlighted,
								},
							]"
							data-test-id="agent-quality-model-row"
							:data-kind="row.kind"
							:data-selected="isSelected(row) ? 'true' : undefined"
							:data-failed="row.failed ? 'true' : undefined"
							:data-highlighted="row.highlighted ? 'true' : undefined"
							@click="select(row)"
						>
							<span role="rowheader" :class="[$style.cell, $style.labelCell]">
								<!-- A real radio per row: Tab reaches the group, the arrow keys move in it. -->
								<input
									v-if="selectable(row)"
									type="radio"
									:name="radioName"
									:class="$style.radio"
									:checked="isSelected(row)"
									:aria-label="
										i18n.baseText('agentQuality.models.select', {
											interpolate: { model: row.model ?? row.label },
										})
									"
									data-test-id="agent-quality-model-radio"
									@change="select(row)"
									@click.stop
								/>
								<!-- The picker of a pending row, opened in place. -->
								<slot v-if="row.kind === 'pending'" name="picker" />
								<span v-else :class="$style.labelLine">
									<N8nText
										step="sm"
										bold
										color="text-dark"
										data-test-id="agent-quality-model-label"
										>{{ row.label }}</N8nText
									>
									<N8nBadge
										v-if="row.better"
										variant="success"
										size="xsmall"
										data-test-id="agent-quality-model-better"
										>{{ i18n.baseText('agentQuality.models.better') }}</N8nBadge
									>
								</span>
								<button
									v-if="row.model && row.openable"
									type="button"
									:class="$style.modelButton"
									data-test-id="agent-quality-model-open"
									@click.stop="emit('open', row.id)"
								>
									<N8nText step="xs" color="text-light">{{ row.model }}</N8nText>
								</button>
								<N8nText
									v-else-if="row.model"
									step="xs"
									color="text-light"
									data-test-id="agent-quality-model-name"
									>{{ row.model }}</N8nText
								>
								<N8nText
									v-if="row.running"
									step="xs"
									color="text-light"
									data-test-id="agent-quality-model-running"
									>{{ row.running }}</N8nText
								>
							</span>
							<!-- A line across the metrics instead of values, such as the empty state of now. -->
							<span
								v-if="row.note"
								role="cell"
								:class="[$style.cell, $style.failedCell]"
								data-test-id="agent-quality-model-note"
							>
								<N8nText step="sm" color="text-base">{{ row.note.text }}</N8nText>
								<span v-if="row.note.action" :class="$style.failedActions">
									<N8nButton
										variant="outline"
										size="small"
										icon="flask-conical"
										data-test-id="agent-quality-model-note-action"
										@click.stop="emit('noteAction', row.id)"
										>{{ row.note.action }}</N8nButton
									>
								</span>
							</span>
							<!-- A replay that could not run: the reason across the metrics, then Retry. -->
							<span
								v-else-if="row.failed"
								role="cell"
								:class="[$style.cell, $style.failedCell]"
								data-test-id="agent-quality-model-failed"
							>
								<N8nText step="sm" color="text-base">{{ row.failed }}</N8nText>
								<span :class="$style.failedActions">
									<N8nButton
										variant="outline"
										size="small"
										:aria-label="
											i18n.baseText('agentQuality.models.retryLabel', {
												interpolate: { model: row.model ?? row.label },
											})
										"
										data-test-id="agent-quality-model-retry"
										@click.stop="emit('retry', row.id)"
										>{{ i18n.baseText('agentQuality.models.retry') }}</N8nButton
									>
									<N8nIconButton
										v-if="row.removable"
										variant="ghost"
										size="small"
										icon="x"
										:aria-label="
											i18n.baseText('agentQuality.models.remove', {
												interpolate: { model: row.model ?? row.label },
											})
										"
										data-test-id="agent-quality-model-remove"
										@click.stop="emit('remove', row.id)"
									/>
								</span>
							</span>
							<template v-else>
								<span
									v-for="(slot, index) in row.slots"
									:key="slot.id"
									role="cell"
									:class="$style.cell"
									:data-metric="slot.id"
								>
									<Transition
										:enter-from-class="$style.valueHidden"
										:enter-active-class="$style.valueEnter"
									>
										<span v-if="slot.cell" :class="$style.stack">
											<N8nText
												step="sm"
												color="text-dark"
												:class="[$style.number, { [$style.win]: row.wins?.includes(slot.cell.id) }]"
												:data-win="row.wins?.includes(slot.cell.id) ? 'true' : undefined"
												data-test-id="agent-quality-model-value"
												>{{ formatValue(slot.cell.value) }}</N8nText
											>
											<N8nText
												v-if="slot.cell.delta"
												step="2xs"
												:class="[$style.number, $style[slot.cell.tone]]"
												data-test-id="agent-quality-model-delta"
												>{{ formatDelta(slot.cell.delta) }}</N8nText
											>
										</span>
									</Transition>
									<N8nIconButton
										v-if="row.removable && index === row.slots.length - 1"
										variant="ghost"
										size="small"
										icon="x"
										:class="$style.remove"
										:aria-label="
											i18n.baseText('agentQuality.models.remove', {
												interpolate: { model: row.model ?? row.label },
											})
										"
										data-test-id="agent-quality-model-remove"
										@click.stop="emit('remove', row.id)"
									/>
								</span>
							</template>
						</div>
						<!-- The selected row grows a second line across the row, as an accordion. -->
						<div
							v-if="hasDetail(row)"
							:class="[$style.detail, { [$style.detailOpen]: detailOpen(row) }]"
							:inert="!detailOpen(row)"
							:aria-hidden="detailOpen(row) ? undefined : 'true'"
							data-test-id="agent-quality-model-detail"
							:data-open="detailOpen(row) ? 'true' : 'false'"
						>
							<div :class="$style.detailClip">
								<div :class="$style.detailLine">
									<N8nText step="sm" color="text-base" data-test-id="agent-quality-model-summary">{{
										row.applied ? i18n.baseText('agentQuality.models.applied') : row.summary
									}}</N8nText>
									<span :class="$style.detailActions">
										<N8nButton
											v-if="row.applied"
											variant="outline"
											size="small"
											:aria-label="
												i18n.baseText('agentQuality.models.undoLabel', {
													interpolate: { model: row.model ?? row.label },
												})
											"
											data-test-id="agent-quality-undo"
											@click.stop="emit('undo')"
											>{{ i18n.baseText('agentQuality.models.undo') }}</N8nButton
										>
										<template v-else>
											<N8nButton
												variant="outline"
												size="small"
												:aria-label="
													i18n.baseText('agentQuality.models.detailsLabel', {
														interpolate: { model: row.model ?? row.label },
													})
												"
												data-test-id="agent-quality-model-details"
												@click.stop="emit('open', row.id)"
												>{{ i18n.baseText('agentQuality.models.details') }}</N8nButton
											>
											<N8nButton
												variant="solid"
												size="small"
												:aria-label="
													i18n.baseText('agentQuality.models.applyLabel', {
														interpolate: { model: row.model ?? row.label },
													})
												"
												data-test-id="agent-quality-use"
												@click.stop="emit('apply')"
												>{{ i18n.baseText('agentQuality.landing.apply') }}</N8nButton
											>
										</template>
									</span>
								</div>
							</div>
						</div>
						<!-- While the model replays, its run tile opens under its row. -->
						<div
							v-if="row.run"
							:class="[$style.runCard, { [$style.runCardOpen]: row.run.open }]"
							:inert="!row.run.open"
							:aria-hidden="row.run.open ? undefined : 'true'"
							data-test-id="agent-quality-model-run"
							:data-open="row.run.open ? 'true' : 'false'"
						>
							<div :class="$style.runClip">
								<div :class="$style.runInset">
									<AgentRunTile
										:title="row.run.title"
										:phase="row.run.phase"
										:lines="row.run.lines"
										:focus-line-id="row.run.focusLineId"
										:started-at="row.run.startedAt"
									/>
								</div>
							</div>
						</div>
					</div>
				</div>
				<div v-if="$slots.footer" key="__footer" :class="$style.item">
					<slot name="footer" />
				</div>
				<!-- A quiet add row, as at the end of other lists in n8n. -->
				<div v-if="addRow" key="__add" :class="$style.item">
					<button
						type="button"
						:class="$style.addRow"
						:disabled="Boolean(addRow.disabledReason)"
						data-test-id="agent-quality-try-another"
						@click="emit('add')"
					>
						<N8nIcon icon="plus" size="small" :class="$style.addIcon" />
						<N8nText step="sm" :color="addRow.disabledReason ? 'text-light' : 'text-base'">{{
							addRow.label
						}}</N8nText>
						<N8nText
							v-if="addRow.disabledReason"
							step="xs"
							color="text-light"
							data-test-id="agent-quality-try-disabled-reason"
							>{{ addRow.disabledReason }}</N8nText
						>
					</button>
				</div>
			</TransitionGroup>
		</div>
	</div>
</template>

<style module lang="scss">
$row-line: var(--border-width) solid var(--border-color--subtle);

// The table sizes to the panel, so the label column gives way first in a narrow panel.
.wrap {
	container: quality-models / inline-size;
}

// Every card of the tab uses this template, so the columns line up from card to card.
.table {
	--quality-models--columns: minmax(10rem, 1.8fr) repeat(3, minmax(0, 1fr));

	display: grid;
	grid-template-columns: var(--quality-models--columns);
}

.card,
.row,
.item,
.clip {
	display: grid;
	grid-column: 1 / -1;
	grid-template-columns: subgrid;
}

// One white card, as the Sessions list. The rows run from edge to edge, and the card clips their
// tint at its corners.
.card {
	overflow: hidden;
	border-radius: calc(var(--radius) + var(--spacing--5xs));
	outline: var(--border);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--xs);
}

.row {
	position: relative;
	align-items: center;
}

.head {
	padding: var(--spacing--2xs) var(--spacing--xs);
}

// An item is a one-track grid, so a row that comes or goes can ease its height from 0fr to 1fr.
.item {
	grid-template-rows: 1fr;

	& + & {
		border-top: $row-line;
	}
}

.clip {
	position: relative;
	min-height: 0;
	overflow: hidden;
	isolation: isolate;

	// The tint of the selected row, over the row and its second line. It fades in and out.
	&::before {
		content: '';
		position: absolute;
		z-index: -1;
		inset: 0;
		background-color: var(--background--subtle);
		opacity: 0;
		transition: opacity 150ms ease-out;
		pointer-events: none;
	}
}

.clipSelected::before {
	opacity: 1;
}

.itemEnter {
	transition:
		grid-template-rows var(--duration--snappy) var(--easing--ease-out-quint),
		opacity var(--duration--snappy) var(--easing--ease-out-quint);
}

.itemLeave {
	transition:
		grid-template-rows 150ms var(--easing--ease-out-quint),
		opacity 150ms var(--easing--ease-out-quint);
}

.itemHidden {
	grid-template-rows: 0fr;
	opacity: 0;
}

.modelRow {
	min-height: var(--height--3xl);
}

/* DESIGN PREVIEW: the row that "Compare" in the Inbox opened. A tint that fades out once. */
.highlighted {
	animation: compare-highlight 2.4s ease-out both;

	@media (prefers-reduced-motion: reduce) {
		animation: none;
		box-shadow: inset 2px 0 0 var(--color--warning);
	}
}

@keyframes compare-highlight {
	0%,
	40% {
		background-color: var(--color--warning--tint-2);
		box-shadow: inset 2px 0 0 var(--color--warning);
	}
	100% {
		background-color: transparent;
		box-shadow: inset 2px 0 0 transparent;
	}
}

.selectable {
	cursor: pointer;

	@media (hover: hover) and (pointer: fine) {
		&:not(.selected):hover {
			background-color: var(--background--hover);
		}
	}

	&:has(.radio:focus-visible) {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.cell {
	display: flex;
	align-items: center;
	min-width: 0;
	padding: var(--spacing--xs);
}

// The role in bold, and the model under it. It starts on the same edge as the second line of the
// selected row.
.labelCell {
	padding-inline-start: var(--spacing--sm);
	flex-direction: column;
	align-items: flex-start;
	justify-content: center;
	gap: var(--spacing--5xs);
}

.labelLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
}

// The last row: a full-width quiet button that adds a model.
.addRow {
	display: flex;
	grid-column: 1 / -1;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--2xl);
	padding: var(--spacing--2xs) var(--spacing--sm);
	border: none;
	background: none;
	font: inherit;
	text-align: start;
	cursor: pointer;

	@media (hover: hover) and (pointer: fine) {
		&:not(:disabled):hover {
			background-color: var(--background--hover);
		}
	}

	&:disabled {
		cursor: default;
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: calc(-1 * var(--focus--border-width));
	}
}

.addIcon {
	color: var(--text-color--subtle);
}

// The radio stays in the tab order and the accessibility tree; the row's tint shows its state.
.radio {
	position: absolute;
	width: 1px;
	height: 1px;
	margin: 0;
	opacity: 0;
	pointer-events: none;
}

.modelButton {
	padding: 0;
	border: none;
	background: none;
	font: inherit;
	text-align: start;
	cursor: pointer;

	@media (hover: hover) and (pointer: fine) {
		&:hover > * {
			color: var(--text-color);
		}
	}

	&:focus-visible {
		border-radius: var(--radius--xs);
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: 2px;
	}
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

// The best value of a metric among the rows: a quiet weight, no color or badge.
.win {
	font-weight: var(--font-weight--bold);
}

// A value that arrives when a replay ends fades in.
.valueEnter {
	transition: opacity var(--duration--snappy) ease-out;
}

.valueHidden {
	opacity: 0;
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

// The remove button sits at the end of the last cell. It shows on hover and on focus. Without
// hover, it always shows.
.remove {
	margin-inline-start: auto;
	opacity: 0;
	transition: opacity 100ms ease-out;

	@media (hover: none) {
		opacity: 1;
	}
}

.modelRow:hover .remove,
.modelRow:focus-within .remove {
	opacity: 1;
}

// The second line of the selected row opens as an accordion, and closes the same way.
.detail {
	display: grid;
	grid-column: 1 / -1;
	grid-template-rows: 0fr;
	opacity: 0;
	transition:
		grid-template-rows var(--duration--snappy) var(--easing--ease-out-quint),
		opacity var(--duration--snappy) var(--easing--ease-out-quint);
}

.detailOpen {
	grid-template-rows: 1fr;
	opacity: 1;
}

.detailClip {
	min-height: 0;
	overflow: hidden;
}

// The second line is a band of its own under a divider, a little taller than a row.
.detailLine {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs) var(--spacing--sm);
	min-height: var(--height--3xl);
	padding: var(--spacing--xs) var(--spacing--sm);
	border-top: $row-line;
}

.detailActions {
	display: flex;
	gap: var(--spacing--2xs);
	margin-inline-start: auto;
}

// While a model replays, its run tile opens under the row, and closes the same way after.
.runCard {
	display: grid;
	grid-column: 1 / -1;
	grid-template-rows: 0fr;
	opacity: 0;
	transition:
		grid-template-rows var(--duration--snappy) var(--easing--ease-out-quint),
		opacity var(--duration--snappy) var(--easing--ease-out-quint);
}

.runCardOpen {
	grid-template-rows: 1fr;
	opacity: 1;
}

.runClip {
	min-height: 0;
	overflow: hidden;
}

.runInset {
	padding: 0 var(--spacing--xs) var(--spacing--sm);
}

// A replay that could not run: the reason spans the metric columns, and Retry ends the row.
.failedCell {
	grid-column: 2 / -1;
	gap: var(--spacing--sm);
}

.failedActions {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--4xs);
	margin-inline-start: auto;
}

// Reduced motion keeps the fades, which are opacity only, and drops the height change.
@media (prefers-reduced-motion: reduce) {
	.itemEnter,
	.itemLeave,
	.detail,
	.runCard {
		transition: opacity 150ms ease-out;
	}
}

@container quality-models (width < 34rem) {
	.table {
		--quality-models--columns: minmax(7rem, 1.2fr) repeat(3, minmax(0, 1fr));
	}

	.cell {
		padding-inline: var(--spacing--4xs);
	}
}
</style>
