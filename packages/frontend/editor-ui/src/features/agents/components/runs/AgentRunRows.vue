<script setup lang="ts">
/**
 * Live test-run rows, as a scoreboard. One row per goal: the goal, one live text line under it,
 * and a narrow result cell per column (status and time). A single run has one column and no
 * header. A comparison adds a column per model, headed by the model name, and tags the live line
 * with the chip of the column that is talking. At the end, rows where every column ended the same
 * collapse to the goal and the icons, a row that differs says which model missed and why, and the
 * totals come in under a divider.
 *
 * Rows start one after the other, a short step apart, so the list does not light up at once.
 */
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useIntervalFn } from '@vueuse/core';
import { computed, onBeforeUnmount, reactive, ref, useSlots, watch } from 'vue';

import type {
	RunCellStatus,
	RunRow,
	RunRowCell,
	RunRowsColumn,
	RunRowsTotal,
} from './agentRunRows.types';
import { formatElapsed } from './agentRunTile.utils';

/** The step between two rows that start together. */
const STAGGER_MS = 400;
const TICK_MS = 1000;

const props = withDefaults(
	defineProps<{
		title?: string;
		columns: RunRowsColumn[];
		rows: RunRow[];
		totals?: RunRowsTotal[];
		/** Show the totals. By default they come in when every row is done. */
		revealTotals?: boolean;
		/** The header of the first column: "Goal", or "Example" when a row shows its prompt. */
		firstColumnLabel?: string;
		/** Said once after the progress, for example "Sample checks". */
		note?: string;
		/** Replaces "All N done" when every row is done, for example "Tried on 2 examples". */
		doneLabel?: string;
	}>(),
	{
		title: undefined,
		totals: () => [],
		revealTotals: undefined,
		firstColumnLabel: undefined,
		note: undefined,
		doneLabel: undefined,
	},
);

const emit = defineEmits<{ open: [row: RunRow, cell: RunRowCell] }>();

defineSlots<{
	/** Replaces the chip of a column header, for example with a model menu. */
	'column-head'?: (props: { column: RunRowsColumn }) => unknown;
	/** Under the line of a done row, for example "Fix with Assistant". */
	'row-actions'?: (props: { row: RunRow }) => unknown;
	/** At the end of a done row, after the cells, for example a quiet icon button. */
	'row-end'?: (props: { row: RunRow }) => unknown;
}>();

// A row-end slot adds one trailing column to every grid, so cells stay aligned with the totals.
const slots = useSlots();
const hasRowEnd = computed(() => Boolean(slots['row-end']));

const i18n = useI18n();

const compare = computed(() => props.columns.length > 1);
const columnById = computed(() => new Map(props.columns.map((column) => [column.id, column])));

const doneCount = computed(() => props.rows.filter((row) => row.done).length);
const allDone = computed(() => props.rows.length > 0 && doneCount.value === props.rows.length);
const totalsOn = computed(() => props.revealTotals ?? allDone.value);

const progressCount = computed(() =>
	allDone.value
		? (props.doneLabel ??
			i18n.baseText('agentRunRows.progress.done', {
				adjustToNumber: props.rows.length,
				interpolate: { total: String(props.rows.length) },
			}))
		: i18n.baseText('agentRunRows.progress.running', {
				interpolate: { done: String(doneCount.value), total: String(props.rows.length) },
			}),
);
const progress = computed(() =>
	props.note
		? i18n.baseText('agentRunRows.progress.withNote', {
				interpolate: { progress: progressCount.value, note: props.note },
			})
		: progressCount.value,
);

// Staggered start: a row that starts running waits for its slot, one step after the last one.
const started = reactive(new Set<string>());
const timers = new Set<ReturnType<typeof setTimeout>>();
let lastSlot = 0;

function isLive(row: RunRow) {
	return row.cells.some((cell) => cell.status === 'running');
}

watch(
	() => props.rows.filter((row) => isLive(row) && !started.has(row.id)).map((row) => row.id),
	(ids) => {
		for (const id of ids) {
			if (started.has(id)) continue;
			const now = Date.now();
			const slot = Math.max(now, lastSlot + STAGGER_MS);
			lastSlot = slot;
			if (slot === now) {
				started.add(id);
				continue;
			}
			const timer = setTimeout(() => {
				timers.delete(timer);
				started.add(id);
			}, slot - now);
			timers.add(timer);
		}
	},
	{ immediate: true },
);

onBeforeUnmount(() => {
	for (const timer of timers) clearTimeout(timer);
});

/** A row that waits for its slot still looks idle. */
function shownStatus(row: RunRow, cell: RunRowCell): RunCellStatus {
	if (cell.status === 'running' && !started.has(row.id)) return 'idle';
	return cell.status;
}

function rowRunning(row: RunRow) {
	return row.cells.some((cell) => shownStatus(row, cell) === 'running');
}

const now = ref(Date.now());
const anyRunning = computed(() => props.rows.some(isLive));
const { pause, resume } = useIntervalFn(() => (now.value = Date.now()), TICK_MS, {
	immediate: false,
});
watch(
	anyRunning,
	(value) => {
		now.value = Date.now();
		if (value) resume();
		else pause();
	},
	{ immediate: true },
);

function elapsed(row: RunRow, cell: RunRowCell): string {
	const ended = isEnded(cell.status);
	// A known session time beats the time this page measured: the page may have opened late.
	if (ended && cell.durationMs !== undefined) return formatElapsed(cell.durationMs);
	if (cell.startedAt !== undefined && started.has(row.id)) {
		return formatElapsed((cell.endedAt ?? now.value) - cell.startedAt);
	}
	if (cell.durationMs !== undefined) return formatElapsed(cell.durationMs);
	return formatElapsed(0);
}

/** Every column ended the same way: the row folds to the goal and the icons. */
function same(row: RunRow) {
	return compare.value && row.done && !row.missedColumnId;
}

function winner(row: RunRow, cell: RunRowCell) {
	return (
		Boolean(row.missedColumnId) && cell.columnId !== row.missedColumnId && cell.status === 'ok'
	);
}

function isEnded(status: RunCellStatus) {
	return status === 'ok' || status === 'failed' || status === 'unchecked';
}

function lineText(row: RunRow): string {
	if (!row.line) return '';
	if (row.missedColumnId && !row.line.plain) {
		return i18n.baseText('agentRunRows.missed', { interpolate: { reason: row.line.text } });
	}
	return row.line.text;
}

/** The whole line, with its model, for the tooltip of a line that does not fit. */
function lineTitle(row: RunRow): string {
	const chip = lineChip(row);
	return chip ? `${chip} ${lineText(row)}` : lineText(row);
}

/** The cell that the "Open replay" link of a line opens: the column of the line. */
function replayCell(row: RunRow): RunRowCell | undefined {
	if (!row.done || !row.line?.replay) return undefined;
	return row.cells.find((cell) => cell.columnId === row.line?.columnId && cell.sessionId);
}

function lineChip(row: RunRow): string | undefined {
	if (!compare.value || !row.line?.columnId) return undefined;
	return columnById.value.get(row.line.columnId)?.model;
}

/** The session that a click on the row opens: the column that missed, or the first one. */
function primaryCell(row: RunRow): RunRowCell | undefined {
	const missed = row.cells.find((cell) => cell.columnId === row.missedColumnId);
	return [missed, ...row.cells].find((cell) => cell?.sessionId);
}

function openable(row: RunRow) {
	return row.done && primaryCell(row) !== undefined;
}

function onOpen(row: RunRow, cell?: RunRowCell) {
	const target = cell ?? primaryCell(row);
	if (target?.sessionId) emit('open', row, target);
}

const ICON_CLASS: Record<RunCellStatus, string> = {
	idle: 'isIdle',
	running: 'isRunning',
	ok: 'isOk',
	failed: 'isFailed',
	unchecked: 'isUnchecked',
};

function statusLabel(status: RunCellStatus): string {
	return i18n.baseText(`agentRunRows.status.${status}`);
}

/** A result cell that opens a replay says what it opens: "Open replay: <example>, <model>, <result>". */
function cellLabel(row: RunRow, cell: RunRowCell): string {
	const result =
		cell.status === 'ok' || cell.status === 'failed' || cell.status === 'unchecked'
			? i18n.baseText(`agentRunRows.result.${cell.status}`)
			: statusLabel(cell.status);
	return i18n.baseText('agentRunRows.cellOpen', {
		interpolate: {
			example: row.goal,
			model: columnById.value.get(cell.columnId)?.model ?? '',
			result,
		},
	});
}

function cellOpens(row: RunRow, cell: RunRowCell) {
	return row.done && Boolean(cell.sessionId) && compare.value;
}
</script>

<template>
	<section
		:class="[$style.rows, { [$style.compare]: compare }]"
		:aria-label="title"
		data-test-id="agent-run-rows"
		:data-mode="compare ? 'compare' : 'single'"
	>
		<header v-if="title || rows.length" :class="$style.head">
			<N8nText v-if="title" tag="h3" step="sm" bold color="text-dark" :class="$style.title">{{
				title
			}}</N8nText>
			<span :class="$style.progress" aria-live="polite" data-test-id="agent-run-rows-progress">
				<Transition
					mode="out-in"
					:enter-from-class="$style.swapOut"
					:leave-to-class="$style.swapOut"
					:enter-active-class="$style.swapping"
					:leave-active-class="$style.swapping"
				>
					<N8nText :key="progress" step="xs" color="text-light">{{ progress }}</N8nText>
				</Transition>
			</span>
		</header>

		<div
			v-if="compare"
			:class="[$style.grid, $style.columnsHead, { [$style.withEnd]: hasRowEnd }]"
			role="presentation"
		>
			<span :class="$style.headLine">
				<N8nText step="2xs" color="text-light">{{
					firstColumnLabel ?? i18n.baseText('agentRunRows.goal')
				}}</N8nText>
			</span>
			<div
				v-for="(column, index) in columns"
				:key="column.id"
				:class="[$style.columnHead, { [$style.candidate]: index > 0 }]"
				:data-column="column.id"
			>
				<N8nText v-if="column.label" step="2xs" color="text-light" :class="$style.columnLabel">{{
					column.label
				}}</N8nText>
				<!-- The model line has the height of a dropdown, with or without one, so both headers match. -->
				<span :class="$style.headLine">
					<slot name="column-head" :column="column">
						<span :class="$style.chip" :title="column.model">{{ column.model }}</span>
					</slot>
				</span>
			</div>
			<span v-if="hasRowEnd" aria-hidden="true" />
		</div>

		<ul :class="$style.list" role="list">
			<li
				v-for="row in rows"
				:key="row.id"
				:class="[
					$style.frame,
					{
						[$style.running]: rowRunning(row),
						[$style.same]: same(row),
						[$style.openable]: openable(row),
					},
				]"
				data-test-id="agent-run-row"
				:data-row-id="row.id"
				:data-done="row.done || undefined"
				:data-same="same(row) || undefined"
				:data-missed="row.missedColumnId"
			>
				<span :class="$style.sweep" aria-hidden="true" />
				<div :class="$style.inner">
					<button
						v-if="openable(row)"
						type="button"
						:class="$style.open"
						:aria-label="i18n.baseText('agentRunRows.open', { interpolate: { goal: row.goal } })"
						data-test-id="agent-run-row-open"
						@click="onOpen(row)"
					/>
					<div :class="[$style.grid, { [$style.withEnd]: hasRowEnd }]">
						<div :class="$style.text">
							<N8nText step="sm" color="text-dark" :class="$style.goal" :title="row.goal">{{
								row.goal
							}}</N8nText>
							<div :class="$style.lineWrap">
								<div :class="$style.lineClip">
									<p
										:class="$style.line"
										:title="row.line ? lineTitle(row) : undefined"
										aria-live="polite"
										data-test-id="agent-run-row-line"
									>
										<!-- type="transition": the thinking pulse is an animation, and must not hold the swap open. -->
										<Transition
											type="transition"
											mode="out-in"
											:enter-from-class="$style.swapOut"
											:leave-to-class="$style.swapOut"
											:enter-active-class="$style.swapping"
											:leave-active-class="$style.swapping"
										>
											<span
												v-if="row.line"
												:key="`${row.line.columnId ?? ''}:${lineText(row)}`"
												:class="[
													$style.lineText,
													{ [$style.live]: !row.done && started.has(row.id) },
												]"
												:data-column="row.line.columnId"
											>
												<span v-if="lineChip(row)" :class="$style.lineChip">{{
													lineChip(row)
												}}</span>
												<span :class="{ [$style.thinking]: row.line.thinking }">{{
													lineText(row)
												}}</span>
												<N8nButton
													v-if="replayCell(row)"
													variant="ghost"
													size="xsmall"
													:class="$style.replay"
													data-test-id="agent-run-row-replay"
													@click.stop="onOpen(row, replayCell(row))"
													>{{ i18n.baseText('agentRunRows.openReplay') }}</N8nButton
												>
											</span>
										</Transition>
									</p>
									<div v-if="row.done && row.canFix" :class="$style.actions">
										<slot name="row-actions" :row="row" />
									</div>
								</div>
							</div>
						</div>
						<component
							:is="cellOpens(row, cell) ? 'button' : 'div'"
							v-for="(cell, index) in row.cells"
							:key="cell.columnId"
							:type="cellOpens(row, cell) ? 'button' : undefined"
							:aria-label="cellOpens(row, cell) ? cellLabel(row, cell) : undefined"
							:class="[
								$style.cell,
								{ [$style.win]: winner(row, cell), [$style.candidate]: compare && index > 0 },
							]"
							:data-column="cell.columnId"
							:data-status="shownStatus(row, cell)"
							data-test-id="agent-run-row-cell"
							@click.stop="row.done && onOpen(row, cell)"
						>
							<span :class="$style.slot">
								<Transition
									:enter-from-class="$style.iconOut"
									:leave-to-class="$style.iconOut"
									:enter-active-class="$style.iconMoving"
									:leave-active-class="[$style.iconMoving, $style.iconLeaving].join(' ')"
								>
									<span
										:key="shownStatus(row, cell)"
										:class="[$style.icon, $style[ICON_CLASS[shownStatus(row, cell)]]]"
										role="img"
										:aria-label="statusLabel(shownStatus(row, cell))"
									>
										<N8nIcon
											v-if="shownStatus(row, cell) === 'ok'"
											icon="check"
											:size="12"
											:stroke-width="3"
										/>
										<N8nIcon
											v-else-if="shownStatus(row, cell) === 'failed'"
											icon="x"
											:size="12"
											:stroke-width="3"
										/>
										<N8nIcon
											v-else-if="shownStatus(row, cell) === 'unchecked'"
											icon="minus"
											:size="12"
											:stroke-width="3"
										/>
									</span>
								</Transition>
							</span>
							<span :class="[$style.time, { [$style.timeDone]: isEnded(cell.status) }]">{{
								elapsed(row, cell)
							}}</span>
						</component>
						<div v-if="hasRowEnd" :class="$style.rowEnd">
							<slot v-if="row.done" name="row-end" :row="row" />
						</div>
					</div>
				</div>
			</li>
		</ul>

		<div
			v-if="totals.length"
			:class="[$style.end, { [$style.on]: totalsOn }]"
			:aria-hidden="!totalsOn || undefined"
			data-test-id="agent-run-rows-totals"
		>
			<div :class="$style.endClip">
				<div :class="$style.totals">
					<div
						v-for="total in totals"
						:key="total.id"
						:class="[$style.grid, $style.totalRow, { [$style.withEnd]: hasRowEnd }]"
						:data-total="total.id"
					>
						<N8nText step="xs" color="text-base" :class="$style.totalLabel">{{
							total.label
						}}</N8nText>
						<span
							v-for="(value, index) in total.values"
							:key="value.columnId"
							:class="[
								$style.num,
								{ [$style.best]: value.better, [$style.candidate]: compare && index > 0 },
							]"
							:data-better="value.better || undefined"
							data-test-id="agent-run-rows-total-value"
							>{{ value.text }}</span
						>
						<span v-if="hasRowEnd" aria-hidden="true" />
					</div>
				</div>
			</div>
		</div>
	</section>
</template>

<style module lang="scss">
// The width of a result cell: an icon and a m:ss timer.
$cell: 4.5rem;
$cell-compare: 8.5rem;
$row-end: 2rem;
// The space before the first column: the ring of a row and its padding.
$inset: calc(var(--spacing--xs) + var(--border-width));
// The text swap: a short blur and fade.
$swap: calc(var(--duration--snappy) * 0.75);
// The travelling light: one slow turn.
$turn: calc(var(--duration--slow) * 3.2);

.rows {
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.head {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
}

.title {
	margin: 0;
}

.progress {
	display: block;
	min-height: var(--line-height--xl);
}

.grid {
	display: grid;
	grid-template-columns: minmax(0, 1fr) $cell;
	column-gap: var(--spacing--2xs);
	align-items: center;
}

.compare .grid {
	grid-template-columns: minmax(0, 1fr) $cell-compare $cell-compare;
}

.grid.withEnd {
	grid-template-columns: minmax(0, 1fr) $cell $row-end;
}

.compare .grid.withEnd {
	grid-template-columns: minmax(0, 1fr) $cell-compare $cell-compare $row-end;
}

.rowEnd {
	position: relative;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: flex-end;
}

// The header, the rows and the totals share one inset, so a result sits under its header.
.columnsHead {
	align-items: end;
	margin-block-start: var(--spacing--sm);
	padding-inline: $inset;
}

.columnHead {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--5xs);
	min-width: 0;
	padding-block-start: var(--spacing--3xs);
}

// The last line of each header: "Goal", a model name, or a model menu, all the same height.
.headLine {
	display: flex;
	align-items: center;
	justify-content: center;
	min-width: 0;
	max-width: 100%;
	min-height: var(--height--sm);
}

// "Example" sits on the line of the column labels, not on the line of the model names below them.
.columnsHead > .headLine {
	justify-content: flex-start;
	align-self: start;
	min-height: 0;
	padding-block-start: var(--spacing--3xs);
}

// The tried model, as on the Quality landing: a dashed line sets it apart from what is, and a
// faint assistant tint fades out to the right.
.candidate {
	border-inline-start: var(--border-width) dashed var(--border-color);
	background: linear-gradient(
		to right,
		color-mix(in srgb, var(--assistant--color--highlight-1) 7%, transparent),
		transparent
	);
}

// A model name: plain medium text in a quiet colour, no background.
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

.list {
	display: grid;
	gap: var(--spacing--2xs);
	margin: var(--spacing--2xs) 0 0;
	padding: 0;
	list-style: none;
}

.rows:not(.compare) .list {
	margin-block-start: var(--spacing--sm);
}

// The ring: a border-width of padding over the border colour. The light turns behind it.
.frame {
	position: relative;
	padding: var(--border-width);
	overflow: hidden;
	border-radius: var(--radius--sm);
	background: var(--border-color);
	isolation: isolate;
}

.sweep {
	position: absolute;
	top: 50%;
	left: 50%;
	z-index: 0;
	width: 180%;
	aspect-ratio: 1;
	background: conic-gradient(
		from 0deg,
		transparent 0 46%,
		color-mix(in srgb, var(--assistant--color--highlight-1) 50%, transparent) 66%,
		var(--assistant--color--highlight-2) 80%,
		var(--assistant--color--highlight-3) 90%,
		transparent 99%
	);
	opacity: 0;
	transform: translate(-50%, -50%);
	transition: opacity var(--duration--base) var(--easing--ease-out);
	animation: agent-run-rows-turn $turn linear infinite;
	animation-play-state: paused;
	pointer-events: none;
}

.running .sweep {
	opacity: 1;
	animation-play-state: running;
}

.inner {
	position: relative;
	z-index: 1;
	padding: var(--spacing--2xs) var(--spacing--xs);
	border-radius: calc(var(--radius--sm) - var(--border-width));
	background: var(--background--surface);
}

// A done row opens its replay. The button covers the row; the cells sit above it.
.open {
	position: absolute;
	inset: 0;
	z-index: 0;
	padding: 0;
	border: 0;
	border-radius: inherit;
	background: transparent;
	cursor: pointer;

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: calc(var(--focus--border-width) * -1);
	}
}

.openable .inner {
	transition: background-color $swap var(--easing--ease-out);
}

@media (hover: hover) and (pointer: fine) {
	.openable:hover .inner {
		background: var(--background--subtle);
	}
}

.text {
	position: relative;
	min-width: 0;
	pointer-events: none;
}

.goal {
	display: -webkit-box;
	overflow: hidden;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 2;
	line-clamp: 2;
	font-weight: var(--font-weight--medium);
	line-height: var(--line-height--md);
	text-wrap: pretty;
}

// The line folds away when every column ended the same.
.lineWrap {
	display: grid;
	grid-template-rows: 1fr;
	transition:
		grid-template-rows var(--duration--base) var(--easing--ease-out-quint),
		opacity $swap var(--easing--ease-out);
}

.lineClip {
	min-height: 0;
	overflow: hidden;
}

.same .lineWrap {
	grid-template-rows: 0fr;
	opacity: 0;
}

// Always one line, so the row keeps its height while the text changes. The title has the rest.
.line {
	min-height: calc(var(--font-size--xs) * var(--line-height--md));
	margin: var(--spacing--5xs) 0 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	color: var(--text-color--subtle);
	font-size: var(--font-size--xs);
	line-height: var(--line-height--md);
}

.lineText {
	color: var(--text-color--subtle);
	transition: color var(--duration--snappy) var(--easing--ease-out);
}

.live {
	color: var(--text-color);
}

.thinking {
	animation: agent-run-rows-breathe calc(var(--duration--slowest) * 0.93) ease-in-out infinite;
}

// Inline, not inline-block: an inline-block with hidden overflow sits on its bottom edge, not on
// the baseline of the text after it.
.lineChip {
	margin-inline-end: var(--spacing--3xs);
	color: var(--text-color--subtle);
	font-weight: var(--font-weight--medium);
}

.actions {
	position: relative;
	z-index: 1;
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	margin-block-start: var(--spacing--2xs);
	pointer-events: auto;
}

.cell {
	position: relative;
	z-index: 1;
	display: flex;
	align-items: center;
	justify-content: center;
	gap: var(--spacing--3xs);
	align-self: stretch;
	min-height: 2.5rem;
	padding: 0;
	border: 0;
	border-radius: var(--radius--xs);
	background: transparent;
	color: inherit;
	font: inherit;
	transition: background-color var(--duration--snappy) var(--easing--ease-out);
}

// In a row, the tried model keeps only the dashed line: the row is a card, so no tint.
.cell.candidate {
	border-inline-start: var(--border-width) dashed var(--border-color);
	border-start-start-radius: 0;
	border-end-start-radius: 0;
}

.rows:not(.compare) .cell {
	pointer-events: none;
}

button.cell {
	cursor: pointer;

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: calc(var(--focus--border-width) * -1);
	}
}

// "Open replay" at the end of a missed line: a small ghost button over the row's own button.
.replay {
	position: relative;
	z-index: 1;
	margin-inline-start: var(--spacing--2xs);
	pointer-events: auto;
}

// The model that reached the goal when the other missed it. It eases in after its verdict.
.win {
	background: var(--background--success);
	transition-delay: var(--duration--snappy);
}

.slot {
	position: relative;
	display: grid;
	flex: none;
	width: 1.125rem;
	height: 1.125rem;
	place-items: center;
}

.icon {
	display: grid;
	width: 1.125rem;
	height: 1.125rem;
	place-items: center;
	border-radius: var(--radius--full);
	color: var(--text-color--inverse);
}

.isIdle::after,
.isRunning::after {
	content: '';
	width: 0.375rem;
	height: 0.375rem;
	border-radius: var(--radius--full);
	background: var(--border-color);
}

// The running dot takes the first colour of the light.
.isRunning::after {
	background: var(--assistant--color--highlight-1);
}

.isOk {
	background: var(--icon-color--success);
}

.isFailed {
	background: var(--icon-color--danger);
}

// The check could not run: a neutral mark, not a red miss.
.isUnchecked {
	background: var(--background--subtle);
	box-shadow: inset 0 0 0 var(--border-width) var(--border-color);
	color: var(--text-color--subtle);
}

// Icon swap: scale, blur and fade, both icons in the slot while they cross.
.iconMoving {
	transition-property: opacity, scale, filter;
	transition-duration: var(--duration--snappy);
	transition-timing-function: var(--easing--ease-out-quint);
}

.iconLeaving {
	position: absolute;
	inset: 0;
}

.iconOut {
	opacity: 0;
	scale: 0.25;
	filter: blur(0.25rem);
}

.time {
	min-width: 2.6em;
	color: var(--text-color--subtler);
	font-size: var(--font-size--2xs);
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
	transition: color var(--duration--snappy) var(--easing--ease-out);
}

.timeDone {
	color: var(--text-color--subtle);
}

// Text swap: the old text blurs out, the new one blurs in.
.swapping {
	transition-property: opacity, filter;
	transition-duration: $swap;
	transition-timing-function: var(--easing--ease-out);
}

.swapOut {
	opacity: 0;
	filter: blur(0.125rem);
}

// The totals: the space opens first, then the numbers come in.
.end {
	display: grid;
	grid-template-rows: 0fr;
	transition: grid-template-rows var(--duration--base) var(--easing--ease-out-quint);
}

.endClip {
	min-height: 0;
	overflow: hidden;
}

.end.on {
	grid-template-rows: 1fr;
}

.totals {
	display: grid;
	margin-block-start: var(--spacing--md);
	padding-inline: $inset;
	opacity: 0;
	filter: blur(0.25rem);
	translate: 0 var(--spacing--2xs);
	transition-property: opacity, filter, translate;
	transition-duration: var(--duration--base);
	transition-timing-function: var(--easing--ease-out-quint);
}

.end.on .totals {
	opacity: 1;
	filter: none;
	translate: none;
	transition-delay: calc(var(--duration--base) / 4);
}

// The table of the Quality landing: a line over each row that runs through every column, and
// cells that fill the row, so the dashed line of the tried model runs from line to line.
.totalRow {
	align-items: stretch;
	min-height: calc(var(--height--lg) + var(--spacing--2xs) * 2);
	border-block-start: var(--border);

	&:last-child {
		border-block-end: var(--border);
	}
}

.totalLabel {
	display: flex;
	align-items: center;
	font-weight: var(--font-weight--medium);
}

.num {
	display: flex;
	align-items: center;
	justify-content: center;
	padding: var(--spacing--2xs) 0;
	color: var(--text-color);
	font-size: var(--font-size--md);
	font-weight: var(--font-weight--bold);
	font-variant-numeric: tabular-nums;
	text-align: center;
}

// The better value is green, as on the landing.
.best {
	color: var(--text-color--success);
}

// Compare: one table, as on the Quality landing. The example rows are plain rows with a hairline
// over each one, and no gap sits between the header, the rows and the totals, so the tint of the
// tried model runs as one band from its header to the last total.
.compare {
	.list {
		gap: 0;
		margin-block-start: 0;
	}

	.frame {
		padding: 0;
		overflow: visible;
		border-block-start: var(--border);
		border-radius: 0;
		background: none;

		&:last-child {
			border-block-end: var(--border);
		}
	}

	// The light turns around a card; a table row has no card, and its cells show that it runs.
	.sweep {
		display: none;
	}

	// The cells fill the row, so the tint of the tried model has no gap above or below a cell.
	.inner {
		padding: 0 $inset;
		border-radius: 0;
		background: none;
	}

	.text {
		padding-block: var(--spacing--2xs);
	}

	// The tint sits over the row highlight, so a hovered row keeps the band.
	.cell.candidate {
		border-radius: 0;
		background: linear-gradient(
			to right,
			color-mix(in srgb, var(--assistant--color--highlight-1) 7%, transparent),
			transparent
		);
	}

	.totals {
		margin-block-start: 0;
	}

	// The last example row draws the line above the first total.
	.totalRow:first-child {
		border-block-start: none;
	}
}

@media (hover: hover) and (pointer: fine) {
	.compare .openable:hover .inner {
		background: var(--background--hover);
	}
}

@keyframes agent-run-rows-turn {
	to {
		transform: translate(-50%, -50%) rotate(1turn);
	}
}

@keyframes agent-run-rows-breathe {
	50% {
		opacity: 0.45;
	}
}

// Nothing turns or breathes, swaps only fade. A running row keeps a still, lit border, and the
// live status text says what happens.
@media (prefers-reduced-motion: reduce) {
	.sweep {
		display: none;
		animation: none;
	}

	.running {
		background: var(--assistant--color--highlight-1);
	}

	.thinking {
		animation: none;
	}

	.iconOut {
		scale: 1;
		filter: none;
	}

	.swapOut {
		filter: none;
	}

	.totals {
		filter: none;
		translate: none;
	}
}
</style>
