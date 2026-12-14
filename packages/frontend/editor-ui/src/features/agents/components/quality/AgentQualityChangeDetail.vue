<script setup lang="ts">
/**
 * The page of one tried model, inside the Quality tab: what changes, what we found, and what the
 * model did on each example. The rows and the numbers are the real results of the comparison.
 * View opens the replayed session of the example in the side pane. Replay runs the model again on
 * one example, and Replay all on every example. While an example runs, the cell of the model shows
 * its current step and its time, and the result comes back when the run ends.
 */
import { N8nButton, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, onBeforeUnmount, ref, watch } from 'vue';

import AgentRunLine from '@/features/agents/components/runs/AgentRunLine.vue';
import type { AgentRunLineData } from '@/features/agents/components/runs/agentRunTile.types';
import { formatElapsed } from '@/features/agents/components/runs/agentRunTile.utils';
import { useAgentRunSidePane } from '@/features/agents/composables/useAgentRunSidePane';
import {
	resultOf,
	type DetailCell,
	type DetailResult,
	type DetailRow,
} from '@/features/agents/utils/change-detail';
import { formatChatCost, formatChatTime } from '@/features/agents/utils/quality-landing';

/** An example that runs now: its current step, and when this page saw it start. */
export interface DetailLane {
	line: AgentRunLineData;
	startedAt?: number;
}

const props = defineProps<{
	/** The name of the page, as on the model row: "Switch to gpt-5.4-mini". */
	title: string;
	/** The model of now and the model that was tried. */
	modelFrom: string;
	modelTo: string;
	/** What the numbers say, in one or two plain sentences. */
	found: string;
	rows: DetailRow[];
	/** The examples that run now, by row id. */
	lanes: Record<string, DetailLane | undefined>;
}>();

const emit = defineEmits<{
	back: [];
	replay: [row: DetailRow];
	replayAll: [];
	/** Stops the replay. One job runs all the examples, so this stops all of them. */
	stop: [];
}>();

const i18n = useI18n();
const sidePane = useAgentRunSidePane();

function resultText(cell: DetailCell): string {
	const result = resultOf(cell);
	if (result === 'mixed') {
		return i18n.baseText('agentQuality.detail.mixed', {
			interpolate: { reached: String(cell.reached), graded: String(cell.graded) },
		});
	}
	return i18n.baseText(
		result === 'met'
			? 'agentQuality.detail.met'
			: result === 'missed'
				? 'agentQuality.detail.missed'
				: 'agentQuality.detail.noResult',
	);
}

const TONE: Record<DetailResult, 'better' | 'worse' | 'plain'> = {
	met: 'better',
	missed: 'worse',
	mixed: 'plain',
	none: 'plain',
};

const toneClass = (cell: DetailCell, styles: Record<string, string>) =>
	styles[TONE[resultOf(cell)]];

const costText = (cell: DetailCell) =>
	cell.costUsd === null
		? i18n.baseText('agentQuality.landing.unknown')
		: formatChatCost(cell.costUsd);
const timeText = (cell: DetailCell) =>
	cell.durationMs === null
		? i18n.baseText('agentQuality.landing.unknown')
		: formatChatTime(cell.durationMs);

const CLOCK_TICK_MS = 250;

const now = ref(Date.now());
/** When each lane was first seen, for a lane that the run tile has no start time for. */
const seenAt = new Map<string, number>();
let clock: ReturnType<typeof setInterval> | undefined;

/** A replay runs one job for the agent, so no other replay can start while a lane is open. */
const busy = computed(() => Object.values(props.lanes).some((lane) => lane !== undefined));
const canReplayAll = computed(() => !busy.value && props.rows.some((row) => row.goldCaseId));

watch(
	busy,
	(active) => {
		if (active && !clock) {
			now.value = Date.now();
			clock = setInterval(() => (now.value = Date.now()), CLOCK_TICK_MS);
		} else if (!active && clock) {
			clearInterval(clock);
			clock = undefined;
			seenAt.clear();
		}
	},
	{ immediate: true },
);

onBeforeUnmount(() => {
	if (clock) clearInterval(clock);
});

function elapsedOf(id: string, lane: DetailLane): string {
	if (lane.startedAt === undefined && !seenAt.has(id)) seenAt.set(id, Date.now());
	const from = lane.startedAt ?? seenAt.get(id) ?? now.value;
	return formatElapsed(Math.max(0, now.value - from));
}

/** View: the replayed session of the example with this model, read-only, in the side pane. */
function view(row: DetailRow) {
	if (!row.trying.sessionId) return;
	sidePane.open({ threadId: row.trying.sessionId, title: row.title });
}
</script>

<template>
	<div :class="$style.page" data-test-id="agent-quality-change-detail">
		<header :class="$style.header">
			<nav :aria-label="i18n.baseText('agentQuality.detail.breadcrumb')">
				<ol :class="$style.crumbs">
					<li>
						<button
							type="button"
							:class="$style.crumbLink"
							data-test-id="agent-quality-detail-back"
							@click="emit('back')"
						>
							{{ i18n.baseText('agentQuality.detail.improve') }}
						</button>
					</li>
					<li :class="$style.crumbCurrent" aria-current="page">
						<N8nIcon icon="chevron-right" size="small" :class="$style.crumbSep" />
						<N8nText tag="h3" step="sm" bold color="text-dark">{{ title }}</N8nText>
					</li>
				</ol>
			</nav>
			<slot name="header-actions" />
		</header>

		<section :class="$style.section" aria-labelledby="agent-quality-detail-what">
			<N8nText id="agent-quality-detail-what" tag="h4" step="sm" bold color="text-dark">{{
				i18n.baseText('agentQuality.detail.what')
			}}</N8nText>
			<div :class="$style.swap" data-test-id="agent-quality-detail-swap">
				<N8nText step="sm" color="text-light">{{ modelFrom }}</N8nText>
				<N8nIcon icon="arrow-right" size="medium" :class="$style.arrow" />
				<N8nText step="sm" bold color="text-dark">{{ modelTo }}</N8nText>
			</div>
		</section>

		<section v-if="found" :class="$style.section" aria-labelledby="agent-quality-detail-found">
			<N8nText id="agent-quality-detail-found" tag="h4" step="sm" bold color="text-dark">{{
				i18n.baseText('agentQuality.detail.found')
			}}</N8nText>
			<N8nText step="sm" color="text-base" :class="$style.found">{{ found }}</N8nText>
		</section>

		<section :class="$style.section" aria-labelledby="agent-quality-detail-examples">
			<div :class="$style.sectionHead">
				<N8nText id="agent-quality-detail-examples" tag="h4" step="sm" bold color="text-dark">{{
					i18n.baseText('agentQuality.detail.examples')
				}}</N8nText>
				<N8nButton
					variant="outline"
					size="small"
					icon="play"
					:disabled="!canReplayAll"
					data-test-id="agent-quality-detail-replay-all"
					@click="emit('replayAll')"
					>{{ i18n.baseText('agentQuality.detail.replayAll') }}</N8nButton
				>
			</div>
			<!--
				The example, Now, and the model in the band with a last column for View and Replay. Now and
				the model share the width evenly. Replay turns the row's model cell into a live lane.
			-->
			<div
				:class="$style.examples"
				role="table"
				:aria-label="i18n.baseText('agentQuality.detail.examples')"
				data-test-id="agent-quality-detail-examples"
			>
				<span :class="$style.band" aria-hidden="true" />
				<div role="row" :class="$style.exampleRow">
					<span role="columnheader" :class="$style.head" />
					<N8nText role="columnheader" step="2xs" color="text-light" :class="$style.head">{{
						i18n.baseText('agentQuality.detail.nowModel', { interpolate: { model: modelFrom } })
					}}</N8nText>
					<span role="columnheader" :class="[$style.head, $style.withHead]">
						<N8nText step="xs" bold color="text-dark">{{ modelTo }}</N8nText>
					</span>
				</div>
				<div
					v-for="row in rows"
					:key="row.id"
					role="row"
					:class="$style.exampleRow"
					:data-changed="row.changed ? 'true' : undefined"
					data-test-id="agent-quality-detail-example"
				>
					<span role="rowheader" :class="$style.cell">
						<N8nText step="sm" color="text-dark" :class="$style.exampleName">{{
							row.title
						}}</N8nText>
					</span>
					<span role="cell" :class="$style.cell">
						<span :class="$style.stack">
							<N8nText step="sm" :class="toneClass(row.now, $style)">{{
								resultText(row.now)
							}}</N8nText>
							<span :class="$style.costTime">
								<N8nText step="2xs" color="text-light" :class="$style.number">{{
									costText(row.now)
								}}</N8nText>
								<N8nText step="2xs" color="text-light" :class="$style.number">{{
									timeText(row.now)
								}}</N8nText>
							</span>
						</span>
					</span>
					<span
						role="cell"
						:class="[$style.cell, $style.withCell]"
						data-test-id="agent-quality-detail-with"
					>
						<N8nIcon v-if="!lanes[row.id]" icon="arrow-right" size="large" :class="$style.arrow" />
						<!-- The lane and the result share one slot, so the row keeps its height. -->
						<span :class="$style.slot">
							<span
								v-if="lanes[row.id]"
								:class="$style.lane"
								role="status"
								data-test-id="agent-quality-detail-lane"
							>
								<AgentRunLine
									:line="{ ...lanes[row.id]!.line, meta: elapsedOf(row.id, lanes[row.id]!) }"
									:class="$style.laneLine"
									live
									motion="fade"
									@select="view(row)"
								/>
							</span>
							<span
								:class="[$style.stack, { [$style.hidden]: lanes[row.id] }]"
								:aria-hidden="lanes[row.id] ? 'true' : undefined"
							>
								<N8nText
									step="sm"
									:bold="resultOf(row.now) !== resultOf(row.trying)"
									:class="toneClass(row.trying, $style)"
									>{{ resultText(row.trying) }}</N8nText
								>
								<span :class="$style.costTime">
									<N8nText
										step="2xs"
										:color="row.changed ? 'text-dark' : 'text-light'"
										:class="$style.number"
										>{{ costText(row.trying) }}</N8nText
									>
									<N8nText
										step="2xs"
										:color="row.changed ? 'text-dark' : 'text-light'"
										:class="$style.number"
										>{{ timeText(row.trying) }}</N8nText
									>
								</span>
							</span>
						</span>
						<span :class="$style.actions">
							<N8nButton
								variant="outline"
								size="small"
								:disabled="!row.trying.sessionId"
								:aria-label="
									i18n.baseText('agentQuality.detail.viewLabel', {
										interpolate: { name: row.title },
									})
								"
								data-test-id="agent-quality-detail-view"
								@click="view(row)"
								>{{ i18n.baseText('agentQuality.detail.view') }}</N8nButton
							>
							<N8nButton
								variant="outline"
								size="small"
								:icon="lanes[row.id] ? 'square' : 'play'"
								:disabled="lanes[row.id] ? false : busy || !row.goldCaseId"
								:aria-label="
									i18n.baseText(
										lanes[row.id]
											? 'agentQuality.detail.stopLabel'
											: 'agentQuality.detail.replayLabel',
										{ interpolate: { name: row.title } },
									)
								"
								data-test-id="agent-quality-detail-replay"
								@click="lanes[row.id] ? emit('stop') : emit('replay', row)"
								>{{
									i18n.baseText(
										lanes[row.id] ? 'agentQuality.detail.stop' : 'agentQuality.detail.replay',
									)
								}}</N8nButton
							>
						</span>
					</span>
				</div>
			</div>
		</section>
	</div>
</template>

<style module lang="scss">
$row-line: var(--border-width) solid var(--border-color--subtle);

// The breadcrumb on the page background, then one card for each section, evenly spaced.
.page {
	// The example name, then Now (one third) and the model with its buttons (two thirds).
	--quality-detail--columns: minmax(0, 0.9fr) minmax(0, 1fr) minmax(0, 2fr);

	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: 100%;
}

.header {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.crumbs {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--4xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.crumbLink {
	padding: 0;
	border: none;
	background: none;
	color: var(--text-color--subtle);
	font: inherit;
	font-size: var(--font-size--sm);
	cursor: pointer;

	@media (hover: hover) and (pointer: fine) {
		&:hover {
			color: var(--text-color);
		}
	}

	&:focus-visible {
		border-radius: var(--radius--xs);
		outline: var(--focus--border-width) solid var(--focus--border-color);
		outline-offset: 2px;
	}
}

.crumbCurrent {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.crumbSep {
	color: var(--text-color--subtle);
}

// The card of the Past improvements list: an outline, a small shadow, the radius of a card.
.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
	padding: var(--spacing--sm);
	border-radius: calc(var(--radius) + var(--spacing--5xs));
	outline: var(--border);
	background-color: var(--background--surface);
	box-shadow: var(--shadow--xs);
}

.swap {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: var(--spacing--2xs);
}

.found {
	max-width: 65ch;
	text-wrap: pretty;
}

// The header of the examples: the title, and Replay all on the trailing side.
.sectionHead {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

// The examples: one grid, so the columns line up from row to row.
.examples {
	display: grid;
	position: relative;
	isolation: isolate;
	grid-template-columns: var(--quality-detail--columns);
}

.exampleRow {
	display: contents;
}

.head {
	display: flex;
	align-items: flex-end;
	min-width: 0;
	padding-block: var(--spacing--2xs);
}

.withHead {
	padding-inline-start: var(--spacing--sm);
}

.cell {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--xs);
	min-width: 0;
	padding-block: var(--spacing--xs);
	border-top: $row-line;
}

.withCell {
	padding-inline-start: var(--spacing--sm);
}

.exampleName {
	min-width: 0;
	padding-inline-end: var(--spacing--sm);
	overflow-wrap: break-word;
	text-wrap: pretty;
}

.stack {
	display: flex;
	flex: 1;
	flex-direction: column;
	min-width: 0;
}

// The lane and the result in one grid cell: the taller of the two sets the row height.
.slot {
	display: grid;
	flex: 1;
	min-width: 0;

	> * {
		grid-area: 1 / 1;
	}
}

// A lane of the run tile: the status icon, the current step in muted text, the time on the right.
.lane {
	display: flex;
	align-items: center;
	min-width: 0;
}

.laneLine {
	flex: 1;

	[data-test-id='agent-run-line-text'] {
		color: var(--text-color--subtle);
	}
}

.hidden {
	visibility: hidden;
}

// Cost and time, quiet under the result, kept apart by space alone.
.costTime {
	display: flex;
	flex-wrap: wrap;
	column-gap: var(--spacing--2xs);
}

// View, at the end of the model column, inside the band.
.actions {
	display: flex;
	flex-shrink: 0;
	align-items: flex-start;
	gap: var(--spacing--4xs);
	padding-inline-end: var(--spacing--2xs);
}

// The band behind the whole model column, its buttons too. The model takes two thirds of the room
// after the example name, and now one third.
.band {
	position: absolute;
	z-index: -1;
	inset: 0;
	// An absolute item with an auto end line spans to the grid edge, so the column gets an end line.
	// The rows stay auto, so the band runs the full height.
	grid-column: 3 / 4;
	border: var(--border-width) solid
		color-mix(in srgb, var(--assistant--color--highlight-1) 16%, transparent);
	border-radius: var(--radius--sm);
	background: linear-gradient(
		to bottom,
		color-mix(in srgb, var(--assistant--color--highlight-1) 1.5%, transparent),
		color-mix(in srgb, var(--assistant--color--highlight-1) 8%, transparent)
	);
	pointer-events: none;
}

.better {
	color: var(--text-color--success);
}

.worse {
	color: var(--text-color--danger);
}

.plain {
	color: var(--text-color);
}

.arrow {
	flex-shrink: 0;
	color: var(--border-color--stronger);
}

.number {
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
}
</style>
