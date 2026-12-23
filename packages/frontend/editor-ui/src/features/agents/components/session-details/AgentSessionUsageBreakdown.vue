<script lang="ts" setup>
import { N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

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

function share(part: number): number {
	return props.usage.totalTokens > 0 ? part / props.usage.totalTokens : 0;
}
</script>

<template>
	<div :class="$style.card" data-testid="session-usage-breakdown">
		<div v-if="props.title" :class="$style.cardHeader">
			<N8nText step="sm" bold>{{ props.title }}</N8nText>
			<N8nText v-if="props.meta" step="xs" color="text-light">{{ props.meta }}</N8nText>
		</div>

		<div :class="$style.meter" role="presentation">
			<span
				v-for="segment in segments"
				:key="segment.key"
				:class="[$style.segment, $style[segment.key]]"
				:style="{ width: `${share(segment.value) * 100}%` }"
			/>
		</div>

		<dl :class="$style.legend">
			<template v-for="segment in segments" :key="segment.key">
				<dt>
					<span :class="[$style.dot, $style[segment.key]]" />
					{{ segment.label }}
				</dt>
				<N8nTooltip as-child :content="tokenCount(segment.value)" placement="left">
					<dd :class="$style.share">{{ percentFormatter.format(share(segment.value)) }}</dd>
				</N8nTooltip>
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
	height: var(--spacing--2xs);
	overflow: hidden;
	border-radius: var(--radius--full);
	background-color: var(--background--hover);
}

.segment {
	flex-shrink: 0;
}

.dot {
	display: inline-block;
	vertical-align: middle;
	width: var(--spacing--2xs);
	height: var(--spacing--2xs);
	margin-right: var(--spacing--3xs);
	border-radius: var(--radius--full);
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
		text-align: right;
		user-select: none;
	}
}

.share {
	color: var(--text-color--subtler);
}
</style>
