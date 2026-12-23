<script lang="ts" setup>
import { N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import type { TimelineTokenBreakdown } from '../../session-timeline.types';

/**
 * Where the tokens of a turn or a session went, as a stacked meter with a legend:
 * input split into prompt cache reads, cache writes and uncached tokens, and output.
 */
const props = defineProps<{
	usage: TimelineTokenBreakdown;
	title?: string;
	/** Quiet text on the right of the title, such as the duration. **/
	meta?: string;
	/** The row under the total, such as the cost or the credits. **/
	price?: { label: string; value: string };
	/** Shown when the model reported no cache reads or writes. **/
	noCacheDataText: string;
}>();

const i18n = useI18n();

const numberFormatter = new Intl.NumberFormat('en-US');
const percentFormatter = new Intl.NumberFormat('en-US', {
	style: 'percent',
	maximumFractionDigits: 0,
});

const hasCacheData = computed(
	() => props.usage.cacheReadTokens !== null || props.usage.cacheWriteTokens !== null,
);

const segments = computed(() => {
	const cacheRead = props.usage.cacheReadTokens ?? 0;
	const cacheWrite = props.usage.cacheWriteTokens ?? 0;
	const input = hasCacheData.value
		? [
				{
					key: 'cacheRead',
					label: i18n.baseText('agentSessions.timeline.usage.cacheRead'),
					value: cacheRead,
				},
				{
					key: 'cacheWrite',
					label: i18n.baseText('agentSessions.timeline.usage.cacheWrite'),
					value: cacheWrite,
				},
				{
					key: 'uncached',
					label: i18n.baseText('agentSessions.timeline.usage.uncached'),
					value: Math.max(0, props.usage.inputTokens - cacheRead - cacheWrite),
				},
			]
		: [
				{
					key: 'input',
					label: i18n.baseText('agentSessions.timeline.usage.input'),
					value: props.usage.inputTokens,
				},
			];
	return [
		...input,
		{
			key: 'output',
			label: i18n.baseText('agentSessions.timeline.usage.output'),
			value: props.usage.outputTokens,
		},
	];
});

function tokenCount(value: number): string {
	return i18n.baseText('agentSessions.details.tokenCount', {
		interpolate: { count: numberFormatter.format(value) },
	});
}

/** The part under the pointer, in the meter or the legend. The other parts fade. **/
const hoveredKey = ref<string>();

/** A part without tokens has no bar to point at, so it does not highlight. **/
function onHover(segment: { key: string; value: number }) {
	if (segment.value > 0) hoveredKey.value = segment.key;
}

function isDimmed(key: string): boolean {
	return hoveredKey.value !== undefined && hoveredKey.value !== key;
}

function share(part: number): number {
	return props.usage.totalTokens > 0 ? part / props.usage.totalTokens : 0;
}

/** Keeps the legend true to the meter: a visible part never reads 0%, and a part next to others never reads 100%. **/
function shareLabel(part: number): string {
	const value = share(part);
	if (part > 0 && value < 0.005) return '<1%';
	if (part < props.usage.totalTokens && value >= 0.995) return percentFormatter.format(0.99);
	return percentFormatter.format(value);
}
</script>

<template>
	<div :class="$style.card" data-testid="session-usage-breakdown">
		<div v-if="props.title" :class="$style.cardHeader">
			<N8nText step="sm" bold>{{ props.title }}</N8nText>
			<N8nText v-if="props.meta" step="xs" color="text-light">{{ props.meta }}</N8nText>
		</div>

		<div :class="$style.meter" role="presentation">
			<template v-for="segment in segments" :key="segment.key">
				<span
					v-if="segment.value > 0"
					:class="[$style.segment, $style[segment.key], isDimmed(segment.key) && $style.dimmed]"
					:style="{ flexGrow: segment.value }"
					@mouseenter="onHover(segment)"
					@mouseleave="hoveredKey = undefined"
				/>
			</template>
		</div>

		<dl :class="$style.legend">
			<template v-for="segment in segments" :key="segment.key">
				<dt
					:class="isDimmed(segment.key) && $style.dimmed"
					@mouseenter="onHover(segment)"
					@mouseleave="hoveredKey = undefined"
				>
					<span :class="[$style.dot, $style[segment.key]]" />
					{{ segment.label }}
				</dt>
				<N8nTooltip as-child :content="tokenCount(segment.value)" placement="left">
					<dd
						:class="[$style.share, isDimmed(segment.key) && $style.dimmed]"
						tabindex="0"
						:aria-label="`${shareLabel(segment.value)}, ${tokenCount(segment.value)}`"
						@mouseenter="onHover(segment)"
						@mouseleave="hoveredKey = undefined"
						@focus="onHover(segment)"
						@blur="hoveredKey = undefined"
					>
						{{ shareLabel(segment.value) }}
					</dd>
				</N8nTooltip>
			</template>

			<template v-if="props.price">
				<dt>{{ props.price.label }}</dt>
				<dd>{{ props.price.value }}</dd>
			</template>
		</dl>

		<N8nText v-if="!hasCacheData" step="xs" color="text-light">
			{{ props.noCacheDataText }}
		</N8nText>
	</div>
</template>

<style module lang="scss">
.card {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	padding-inline: var(--spacing--2xs);
}

.cardHeader {
	display: flex;
	align-items: baseline;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.meter {
	display: flex;
	gap: 1px;
	height: var(--spacing--2xs);
	overflow: hidden;
	border-radius: var(--radius--4xs);
}

.segment {
	flex-basis: 0;
	min-width: 4px;
}

.segment,
.legend dt,
.legend dd {
	transition: opacity var(--duration--snappy) var(--easing--ease-out);
	user-select: none;
}

.dimmed {
	opacity: 0.5;
}

.dot {
	display: inline-block;
	vertical-align: middle;
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	margin-inline-end: var(--spacing--3xs);
	border-radius: var(--radius--4xs);
}

.cacheRead {
	background-color: var(--color--blue-300);
}

.cacheWrite {
	background-color: var(--color--blue-500);
}

.uncached,
.input {
	background-color: var(--color--blue-700);
}

.output {
	background-color: var(--color--orange-400);
}

.legend {
	display: grid;
	grid-template-columns: 1fr auto;
	align-items: baseline;
	column-gap: var(--spacing--sm);
	row-gap: var(--spacing--4xs);
	margin: 0;
	font-size: var(--font-size--2xs);

	dt,
	dd {
		height: var(--height--xs);
		line-height: var(--height--xs);
		font-size: var(--font-size--sm);
	}

	dt {
		color: var(--text-color--subtle);
	}

	dd {
		margin: 0;
		/** Monospace font is OK for UI if numeric values **/
		font-family: var(--font-family--monospace);
		font-variant-numeric: tabular-nums;
		text-align: end;
	}
}

.share {
	color: var(--text-color--subtler);
}
</style>
