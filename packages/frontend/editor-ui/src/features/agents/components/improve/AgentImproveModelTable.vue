<script setup lang="ts">
/**
 * The one table of the Improve tab: a card of model rows with the metrics as columns. Now comes
 * first, then our suggestion when there is one, then the models you test, and last a row that adds
 * a model.
 *
 * The first column carries the role of a row in bold, with the model under it in secondary text.
 * Each cell shows the value and, under it, how it moved against now. `wins` marks the best value
 * of a metric with a quiet weight.
 *
 * The model rows of all cards are one radio group (`radioName`): a click on a row, or the arrow
 * keys, select it. The selected row grows a taller second line: a sentence on the switch, View
 * details and Apply to draft. Our suggestion always carries the purple tint and a tag
 * (`tone: 'suggestion'`). Another selected row takes a light grey tint. A row applied to the draft
 * keeps its second line, with Undo.
 *
 * A row with `examples` shows one card per example under its second line: the simulated user,
 * and now next to the model of the row. A row that runs shows its cards as they play.
 */
import {
	N8nButton,
	N8nDropdownMenu,
	N8nIcon,
	N8nText,
	type DropdownMenuItemProps,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import AgentRunTile from '@/features/agents/components/runs/AgentRunTile.vue';
import type {
	AgentRunLineData,
	AgentRunPhase,
} from '@/features/agents/components/runs/agentRunTile.types';
import { formatPointsChange } from '@/features/agents/utils/comparison-format';
import {
	formatChatCost,
	formatChatTime,
	type LandingDelta,
	type LandingMetricId,
	type LandingValue,
	type ModelCell,
} from '@/features/agents/utils/improve-landing';

/** One example of a row, as a run card. */
export interface ImproveExampleTile {
	id: string;
	title: string;
	phase: AgentRunPhase;
	lines: AgentRunLineData[];
	focusLineId?: string;
	startedAt?: number;
}

export interface AddModelOption {
	value: string;
	label: string;
}

export interface ModelTableRow {
	id: string;
	/** `now` is not selectable. */
	kind: 'now' | 'model';
	/** `suggestion` tints the row purple. Purple marks our suggestion and nothing else. */
	tone?: 'suggestion';
	/** A short tag next to the label, such as "Suggested". */
	tag?: string;
	/** The role of the row, in bold: "Now", "Suggestion", or the model. */
	label: string;
	/** The model, in secondary text under the label. */
	model?: string;
	/** Empty while the model still runs on the gold cases. */
	cells: ModelCell[];
	/** The metrics where this row has the best value. Their values carry a quiet weight. */
	wins?: LandingMetricId[];
	/** One sentence on the switch, on the second line of the selected row. */
	summary?: string;
	/** The row has a report: View details opens it. */
	openable?: boolean;
	/** The model still runs on the gold cases: a short note under the label. */
	running?: string;
	/** The comparison failed or was cancelled: its status, as a short note under the label. */
	ended?: string;
	/** The model is applied to the draft: the second line says so, with Undo. */
	applied?: boolean;
	/** The examples of the row as run cards, under its second line. */
	examples?: ImproveExampleTile[];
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
	/** The user can change the agent: Apply to draft shows. */
	canApply?: boolean;
	/** The user can run the agent: the last row adds a model. */
	canAdd?: boolean;
	/** The models that the last row offers. Without them, it starts the comparison dialog. */
	addOptions?: AddModelOption[];
	/** Why the last row cannot add a model yet, such as too few examples. */
	addDisabledReason?: string;
}>();

const emit = defineEmits<{
	select: [id: string];
	open: [id: string];
	apply: [id: string];
	undo: [];
	add: [modelKey?: string];
}>();

const i18n = useI18n();

const METRICS = [
	{ id: 'goals', key: 'agentImprove.metric.goals' },
	{ id: 'cost', key: 'agentImprove.metric.cost' },
	{ id: 'time', key: 'agentImprove.metric.time' },
] as const;

const selectable = (row: ModelTableRow) => row.kind === 'model' && !row.running;
const isSelected = (row: ModelTableRow) => selectable(row) && row.id === props.selectedId;
/** A row that runs with cards keeps them open, so you watch the run. */
const runningWithCards = (row: ModelTableRow) => Boolean(row.running && row.examples?.length);
const detailOpen = (row: ModelTableRow) =>
	Boolean(row.applied) || isSelected(row) || runningWithCards(row);
const hasDetail = (row: ModelTableRow) => selectable(row) || runningWithCards(row);

const addItems = computed<Array<DropdownMenuItemProps<string>>>(() =>
	(props.addOptions ?? []).map((option) => ({ id: option.value, label: option.label })),
);

function select(row: ModelTableRow) {
	if (selectable(row)) emit('select', row.id);
}

/** Each row with one slot per metric column. A slot is empty while the model runs. */
const shown = computed(() =>
	props.rows.map((row) => ({
		...row,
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

const modelName = (row: ModelTableRow) => row.model ?? row.label;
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

			<div
				role="rowgroup"
				:class="$style.card"
			>
				<div
					v-for="row in shown"
					:key="row.id"
					:class="$style.item"
					:data-test-id="`agent-improve-model-${row.id}`"
				>
					<div
						:class="[
							$style.clip,
							{
								[$style.clipSelected]: isSelected(row),
								[$style.clipSuggestion]: row.tone === 'suggestion',
							},
						]"
					>
						<div
							role="row"
							:class="[
								$style.row,
								$style.modelRow,
								{
									[$style.selectable]: selectable(row),
									[$style.selected]: isSelected(row),
								},
							]"
							data-test-id="agent-improve-model-row"
							:data-kind="row.kind"
							:data-selected="isSelected(row) ? 'true' : undefined"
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
										i18n.baseText('agentImprove.models.select', {
											interpolate: { model: modelName(row) },
										})
									"
									data-test-id="agent-improve-model-radio"
									@change="select(row)"
									@click.stop
								/>
								<span :class="$style.labelLine">
									<N8nText step="sm" bold color="text-dark" data-test-id="agent-improve-model-label">{{
										row.label
									}}</N8nText>
									<span v-if="row.tag" :class="$style.tag" data-test-id="agent-improve-model-tag">{{
										row.tag
									}}</span>
								</span>
								<N8nText
									v-if="row.model"
									step="xs"
									color="text-light"
									data-test-id="agent-improve-model-name"
									>{{ row.model }}</N8nText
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
						</div>
						<!-- The selected row grows a second line across the row, as an accordion. -->
						<div
							v-if="hasDetail(row)"
							:class="[$style.detail, { [$style.detailOpen]: detailOpen(row) }]"
							:inert="!detailOpen(row)"
							:aria-hidden="detailOpen(row) ? undefined : 'true'"
							data-test-id="agent-improve-model-detail"
							:data-open="detailOpen(row) ? 'true' : 'false'"
						>
							<div :class="$style.detailClip">
								<div v-if="selectable(row)" :class="$style.detailLine">
									<N8nText step="sm" color="text-base" data-test-id="agent-improve-model-summary">{{
										row.applied ? i18n.baseText('agentImprove.models.applied') : row.summary
									}}</N8nText>
									<span :class="$style.detailActions">
										<N8nButton
											v-if="row.applied"
											variant="outline"
											size="small"
											:aria-label="
												i18n.baseText('agentImprove.models.undoLabel', {
													interpolate: { model: modelName(row) },
												})
											"
											data-test-id="agent-improve-undo"
											@click.stop="emit('undo')"
											>{{ i18n.baseText('agentImprove.models.undo') }}</N8nButton
										>
										<template v-else>
											<N8nButton
												v-if="row.openable"
												variant="outline"
												size="small"
												:aria-label="
													i18n.baseText('agentImprove.models.detailsLabel', {
														interpolate: { model: modelName(row) },
													})
												"
												data-test-id="agent-improve-model-details"
												@click.stop="emit('open', row.id)"
												>{{ i18n.baseText('agentImprove.models.details') }}</N8nButton
											>
											<N8nButton
												v-if="canApply && !row.ended"
												variant="solid"
												size="small"
												:aria-label="
													i18n.baseText('agentImprove.models.applyLabel', {
														interpolate: { model: modelName(row) },
													})
												"
												data-test-id="agent-improve-apply"
												@click.stop="emit('apply', row.id)"
												>{{ i18n.baseText('agentImprove.models.apply') }}</N8nButton
											>
										</template>
									</span>
								</div>
								<div
									v-if="row.examples?.length"
									:class="$style.examples"
									data-test-id="agent-improve-model-examples"
								>
									<AgentRunTile
										v-for="example in row.examples"
										:key="example.id"
										:title="example.title"
										:phase="example.phase"
										:lines="example.lines"
										:focus-line-id="example.focusLineId"
										:started-at="example.startedAt"
										layout="columns"
										density="compact"
									/>
								</div>
							</div>
						</div>
					</div>
				</div>

				<!-- The last row adds a model. It runs on the same examples as now. -->
				<div v-if="canAdd" :class="$style.item" data-test-id="agent-improve-add-row">
					<div :class="[$style.row, $style.addRow]">
						<span :class="[$style.cell, $style.addCell]">
							<N8nDropdownMenu
								v-if="addItems.length && !addDisabledReason"
								:items="addItems"
								placement="bottom-start"
								data-test-id="agent-improve-add-menu"
								@select="emit('add', $event)"
							>
								<template #trigger>
									<button type="button" :class="$style.addButton" data-test-id="agent-improve-try-another">
										<N8nIcon icon="plus" size="small" />
										{{ i18n.baseText('agentImprove.addModel') }}
									</button>
								</template>
							</N8nDropdownMenu>
							<button
								v-else
								type="button"
								:class="$style.addButton"
								:disabled="Boolean(addDisabledReason)"
								:title="addDisabledReason"
								data-test-id="agent-improve-try-another"
								@click="emit('add')"
							>
								<N8nIcon icon="plus" size="small" />
								{{ i18n.baseText('agentImprove.addModel') }}
							</button>
							<N8nText v-if="addDisabledReason" step="xs" color="text-light">{{
								addDisabledReason
							}}</N8nText>
						</span>
					</div>
				</div>
			</div>
		</div>
	</div>
</template>

<style module lang="scss">
$row-line: var(--border-width) solid var(--border-color--subtle);
$tint: var(--assistant--color--highlight-1);

// The table sizes to the panel, so the label column gives way first in a narrow panel.
.wrap {
	container: improve-models / inline-size;
}

// Every card of the tab uses this template, so the columns line up from card to card.
.table {
	--improve-models--columns: minmax(10rem, 1.8fr) repeat(3, minmax(0, 1fr));

	display: grid;
	grid-template-columns: var(--improve-models--columns);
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

.item + .item {
	border-top: $row-line;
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

// Our suggestion keeps its purple tint, selected or not. Only its second line comes and goes.
.clipSuggestion::before {
	background: linear-gradient(
		to right,
		color-mix(in srgb, #{$tint} 8%, transparent),
		color-mix(in srgb, #{$tint} 3%, transparent)
	);
	opacity: 1;
}

.modelRow {
	min-height: var(--height--3xl);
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

// The radio stays in the tab order and the accessibility tree; the row's tint shows its state.
.radio {
	position: absolute;
	width: 1px;
	height: 1px;
	margin: 0;
	opacity: 0;
	pointer-events: none;
}

.labelLine {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	min-width: 0;
}

.tag {
	padding: 0 var(--spacing--4xs);
	border-radius: var(--radius--sm);
	background-color: color-mix(in srgb, #{$tint} 14%, transparent);
	color: var(--text-color);
	font-size: var(--font-size--3xs);
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--xl);
	white-space: nowrap;
}

// The cards of the examples, under the second line of the row.
.examples {
	display: grid;
	gap: var(--spacing--3xs);
	padding: var(--spacing--2xs) var(--spacing--sm) var(--spacing--sm);
	border-top: $row-line;
}

.addRow {
	min-height: var(--height--2xl);
}

.addCell {
	grid-column: 1 / -1;
	gap: var(--spacing--xs);
	padding-inline-start: var(--spacing--xs);
}

.addButton {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
	height: var(--height--md);
	padding: 0 var(--spacing--2xs);
	border: none;
	border-radius: var(--radius--2xs);
	background: none;
	color: var(--text-color--subtle);
	font-family: inherit;
	font-size: var(--font-size--sm);
	cursor: pointer;

	&:hover:not(:disabled) {
		background-color: var(--background--hover);
		color: var(--text-color);
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
	}

	&:disabled {
		cursor: not-allowed;
		opacity: 0.6;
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

// Reduced motion keeps the fade, which is opacity only, and drops the height change.
@media (prefers-reduced-motion: reduce) {
	.detail {
		transition: opacity 150ms ease-out;
	}
}

@container improve-models (width < 34rem) {
	.table {
		--improve-models--columns: minmax(7rem, 1.2fr) repeat(3, minmax(0, 1fr));
	}

	.cell {
		padding-inline: var(--spacing--4xs);
	}
}
</style>
