<script setup lang="ts">
/**
 * One run as a tile: a title, a status, a user line and one agent line for each lane. It knows
 * nothing about where its data comes from. `useAgentRunTile` turns a stream of run events into its
 * props, and a parent can pass lines of its own.
 *
 * Stack layout (one run, Play all): new text types in, a light travels around the 1px edge, and at
 * the end the tile tints and pops once. `ended` is the quiet form of a finished run.
 *
 * Columns layout (a comparison): the user line spans the tile and each lane has its own column from
 * the start, so nothing jumps at the end. Text fades in place and the light is slower and softer,
 * because every row runs at once. At the end the verdicts land, the better side eases to the success
 * background, and lanes that ended the same fold to one slim line each.
 */
import { N8nText } from '@n8n/design-system';
import { useI18n, type BaseTextKey } from '@n8n/i18n';
import { useNow } from '@vueuse/core';
import { computed, ref, watch } from 'vue';

import AgentRunLine from './AgentRunLine.vue';
import type {
	AgentRunDensity,
	AgentRunLayout,
	AgentRunLineData,
	AgentRunLineSelectEvent,
	AgentRunPhase,
	AgentRunVerdict,
} from './agentRunTile.types';
import { compareLanes, formatElapsed, verdictOf } from './agentRunTile.utils';

const props = withDefaults(
	defineProps<{
		title: string;
		phase: AgentRunPhase;
		/** The user line first, then one agent line for each lane. */
		lines: AgentRunLineData[];
		/** The line that changed last. The other lines fade back. */
		focusLineId?: string;
		/** When the run started, for the elapsed time. */
		startedAt?: number;
		density?: AgentRunDensity;
		layout?: AgentRunLayout;
		/** Keep the standard surface when it finishes: only the status carries the colour. */
		plain?: boolean;
		/** The user paused the updates: the elapsed time and the light stop where they are. */
		paused?: boolean;
	}>(),
	{ focusLineId: undefined, startedAt: undefined, density: 'regular', layout: 'stack' },
);

const emit = defineEmits<{ select: [event: AgentRunLineSelectEvent] }>();

const i18n = useI18n();
const now = useNow({ interval: 1000 });
/** The time when the user paused the updates. The elapsed time stays at it. */
const pausedAt = ref<number | null>(null);
watch(
	() => props.paused,
	(paused) => {
		pausedAt.value = paused ? now.value.getTime() : null;
	},
	{ immediate: true },
);

const VERDICT_STATUS_KEYS = {
	achieved: 'agentRunTile.status.achieved',
	not_achieved: 'agentRunTile.status.not_achieved',
	inconclusive: 'agentRunTile.status.inconclusive',
	failed: 'agentRunTile.status.failed',
} as const satisfies Record<AgentRunVerdict, BaseTextKey>;

const SLIM_KEYS = {
	achieved: 'agentRunTile.slim.achieved',
	not_achieved: 'agentRunTile.slim.not_achieved',
	inconclusive: 'agentRunTile.slim.inconclusive',
	failed: 'agentRunTile.slim.failed',
} as const satisfies Record<AgentRunVerdict, BaseTextKey>;

const userLine = computed(() => props.lines.find((line) => line.role === 'user'));
const agentLines = computed(() => props.lines.filter((line) => line.role === 'agent'));

const columns = computed(() => props.layout === 'columns');
const live = computed(() => props.phase !== 'ended');
const running = computed(() => props.phase === 'running' || props.phase === 'checking');
const finished = computed(() => props.phase === 'done' || props.phase === 'ended');
const comparison = computed(() => compareLanes(agentLines.value));
const multiLane = computed(() => agentLines.value.length > 1);
const endedSame = computed(() => finished.value && comparison.value.kind === 'same');

const status = computed(() => {
	if (props.phase === 'queued') return i18n.baseText('agentRunTile.status.queued');
	if (props.phase === 'checking') return i18n.baseText('agentRunTile.status.checking');
	if (props.phase === 'running') {
		return props.startedAt === undefined
			? i18n.baseText('agentRunTile.status.running')
			: formatElapsed((pausedAt.value ?? now.value.getTime()) - props.startedAt);
	}
	// In columns the verdicts sit in their columns, under the models in the header.
	if (columns.value) return '';
	const result = comparison.value;
	if (result.kind === 'single') {
		return result.verdict ? i18n.baseText(VERDICT_STATUS_KEYS[result.verdict]) : '';
	}
	if (result.kind === 'same') return i18n.baseText('agentRunTile.status.same');
	return i18n.baseText(`agentRunTile.status.${result.kind}`, {
		interpolate: { label: result.label },
	});
});

/** The tint of the live finish of a stack: success or danger when every lane ended the same way. */
const tone = computed((): 'success' | 'danger' | undefined => {
	if (!finished.value || columns.value) return undefined;
	const verdicts = new Set(agentLines.value.map(verdictOf));
	if (verdicts.size !== 1) return undefined;
	const [verdict] = verdicts;
	if (verdict === 'achieved') return 'success';
	if (verdict === 'not_achieved' || verdict === 'failed') return 'danger';
	return undefined;
});

/** A finished stack folds lanes that ended the same into the first one. */
const stackAgentLines = computed(() =>
	multiLane.value && endedSame.value ? agentLines.value.slice(0, 1) : agentLines.value,
);

/** Columns that ended the same keep one slim line each: the verdict in a few words. */
const columnLines = computed((): AgentRunLineData[] =>
	endedSame.value
		? agentLines.value.map((line) => {
				const verdict = verdictOf(line);
				return verdict ? { ...line, text: i18n.baseText(SLIM_KEYS[verdict]) } : line;
			})
		: agentLines.value,
);

/**
 * The user line of the columns layout. It keeps its last text while it folds away, so the fold does
 * not show an empty line.
 */
const shownUserLine = ref<AgentRunLineData | undefined>(userLine.value);
watch(userLine, (line) => {
	if (line?.text) shownUserLine.value = line;
});
// It stays open while the row runs, so the row keeps its height. A finished row folds it when the
// lanes ended the same, or when there is no goal to show.
const userFolded = computed(
	() =>
		props.density === 'compact' || (finished.value && (endedSame.value || !userLine.value?.text)),
);

function isBetterLane(line: AgentRunLineData): boolean {
	return (
		finished.value &&
		verdictOf(line) === 'achieved' &&
		agentLines.value.some((other) => verdictOf(other) !== 'achieved')
	);
}

function isDim(line: AgentRunLineData): boolean {
	return live.value && props.focusLineId !== undefined && props.focusLineId !== line.id;
}

/** Only a row that finishes differently gets the settle. A same row folds instead. */
const settles = computed(() => props.phase === 'done' && !(columns.value && endedSame.value));
</script>

<template>
	<article
		:class="[
			$style.tile,
			$style[density],
			{
				[$style.quiet]: columns,
				[$style.running]: running,
				[$style.paused]: paused,
				[$style.pop]: settles && !columns,
				[$style.settle]: settles && columns,
				[$style.success]: !plain && phase === 'done' && tone === 'success',
				[$style.danger]: !plain && phase === 'done' && tone === 'danger',
			},
		]"
		:style="{ '--agent-run-tile--lanes': String(Math.max(agentLines.length, 1)) }"
		:aria-busy="running"
		data-test-id="agent-run-tile"
		:data-phase="phase"
		:data-tone="tone"
		:data-same="endedSame || undefined"
	>
		<span :class="$style.swirl" aria-hidden="true" />
		<div :class="$style.inner">
			<header :class="$style.header">
				<N8nText
					:size="density === 'compact' ? 'small' : 'medium'"
					color="text-dark"
					:class="$style.title"
					:title="title"
					data-test-id="agent-run-tile-title"
					>{{ title }}</N8nText
				>
				<N8nText
					size="small"
					:color="
						phase === 'done' && tone ? tone : finished && !multiLane ? 'text-base' : 'text-light'
					"
					:class="$style.status"
					role="status"
					data-test-id="agent-run-tile-status"
					>{{ status }}</N8nText
				>
			</header>

			<template v-if="columns">
				<div
					:class="[$style.fold, { [$style.folded]: userFolded }]"
					:aria-hidden="userFolded || undefined"
				>
					<div :class="$style.foldInner">
						<AgentRunLine
							v-if="shownUserLine"
							:line="shownUserLine"
							:dim="isDim(shownUserLine)"
							:live="live"
							:dense="density === 'compact'"
							motion="fade"
							wrap
							:clamp="2"
							@select="emit('select', $event)"
						/>
					</div>
				</div>
				<div :class="$style.columns" data-test-id="agent-run-tile-columns">
					<AgentRunLine
						v-for="line in columnLines"
						:key="line.id"
						:line="line"
						:dim="isDim(line)"
						:live="live"
						:highlight="isBetterLane(line)"
						:dense="density === 'compact'"
						motion="fade"
						wrap
						@select="emit('select', $event)"
					/>
				</div>
			</template>

			<template v-else>
				<AgentRunLine
					v-if="userLine && density !== 'compact'"
					:line="userLine"
					:dim="isDim(userLine)"
					:live="live"
					@select="emit('select', $event)"
				/>
				<AgentRunLine
					v-for="line in stackAgentLines"
					:key="line.id"
					:line="line"
					:dim="isDim(line)"
					:live="live"
					:dense="density === 'compact'"
					:show-label="multiLane && !endedSame"
					@select="emit('select', $event)"
				/>
			</template>
		</div>
	</article>
</template>

<style module lang="scss">
// The tile is a 1px ring around an inner card, so the ring can carry the travelling light.
.tile {
	position: relative;
	isolation: isolate;
	overflow: hidden;
	padding: var(--border-width, 1px);
	border-radius: var(--radius--xs);
	background: var(--border-color);
	transition: background-color var(--duration--snappy) ease;
}

.inner {
	position: relative;
	z-index: 1;
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	padding: var(--spacing--sm);
	border-radius: calc(var(--radius--xs) - var(--border-width, 1px));
	background: var(--background--surface);
	transition: background-color var(--duration--snappy) ease;
}

.compact .inner {
	padding: var(--spacing--4xs) var(--spacing--2xs);
	gap: 0;
}

.header {
	display: flex;
	align-items: baseline;
	gap: var(--spacing--2xs);
	min-width: 0;
	margin-bottom: var(--spacing--4xs);
	padding-inline: var(--spacing--4xs);
	line-height: var(--line-height--lg);
}

.compact .header {
	margin-bottom: 0;
}

// The title shrinks, the status never wraps or overflows.
.title {
	flex: 1;
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	font-weight: var(--font-weight--medium);
}

.status {
	flex: none;
	white-space: nowrap;
	font-variant-numeric: tabular-nums;
}

.columns {
	display: grid;
	grid-template-columns: repeat(var(--agent-run-tile--lanes), minmax(0, 1fr));
	column-gap: var(--spacing--sm);
}

// The user line of the columns layout folds away when a row ended the same, or has no goal to show.
.fold {
	display: grid;
	grid-template-rows: 1fr;
	transition:
		grid-template-rows calc(var(--duration--snappy) * 1.6) var(--easing--ease-in-out),
		opacity calc(var(--duration--snappy) * 1.2) ease;
}

.foldInner {
	min-height: 0;
	overflow: hidden;
}

.folded {
	grid-template-rows: 0fr;
	opacity: 0;
}

// The travelling light: a conic sweep that rotates behind the ring. It fades out when the run ends.
.swirl {
	position: absolute;
	top: 50%;
	left: 50%;
	z-index: 0;
	width: 150%;
	aspect-ratio: 1;
	background: conic-gradient(
		from 0deg,
		transparent 0 62%,
		color-mix(in srgb, var(--color--secondary) 55%, transparent) 80%,
		var(--color--secondary) 88%,
		transparent 96%
	);
	opacity: 0;
	transform: translate(-50%, -50%);
	transition: opacity var(--duration--snappy) ease-out;
	animation: agent-run-swirl calc(var(--duration--slowest) * 1.75) linear infinite;
	animation-play-state: paused;
	pointer-events: none;
}

.running .swirl {
	opacity: 1;
	animation-play-state: running;
}

.running.paused .swirl {
	animation-play-state: paused;
}

// Many rows run at once in a comparison: the light is slower and softer, and fades out gently.
.quiet .swirl {
	animation-duration: calc(var(--duration--slow) * 4);
	transition-duration: calc(var(--duration--snappy) * 1.5);
}

.quiet.running .swirl {
	opacity: 0.5;
}

.success {
	background: var(--border-color--success);

	.inner {
		background: var(--background--success);
	}
}

.danger {
	background: var(--border-color--danger);

	.inner {
		background: var(--background--danger);
	}
}

.pop {
	animation: agent-run-pop var(--duration--snappy) var(--easing--ease-out-quint);
}

// The comparison settle is smaller than the pop of a single run.
.settle {
	animation: agent-run-settle calc(var(--duration--snappy) * 1.3) var(--easing--ease-out-quint);
}

@keyframes agent-run-swirl {
	to {
		transform: translate(-50%, -50%) rotate(1turn);
	}
}

@keyframes agent-run-pop {
	35% {
		transform: scale(1.018);
	}
}

@keyframes agent-run-settle {
	40% {
		transform: scale(1.006);
	}
}

@media (prefers-reduced-motion: reduce) {
	// No travelling light: the ring takes the running colour, and the finish only fades.
	.swirl {
		display: none;
	}

	.running {
		background: var(--callout--border-color--secondary);
	}

	.pop,
	.settle {
		animation: none;
	}

	.fold {
		transition: opacity var(--duration--snappy) ease;
	}
}
</style>
