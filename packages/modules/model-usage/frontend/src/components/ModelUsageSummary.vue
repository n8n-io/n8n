<script setup lang="ts">
import type { ModelUsageTotals } from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed } from 'vue';

import { formatCompact, formatCount, formatUsd } from '../model-usage.format';

/** The totals of the range: the estimated cost, the calls and the tokens. */
const props = defineProps<{
	totals: ModelUsageTotals;
	/** New totals are loading. The old ones stay readable. */
	refreshing?: boolean;
}>();

const i18n = useI18n();

/** Calls without a price add nothing to the cost, so a cost of only those calls is unknown. */
const cost = computed(() => {
	const { calls, unpricedCalls, costUsd } = props.totals;
	if (calls > 0 && unpricedCalls === calls) return i18n.baseText('modelUsage.cost.unknown');
	return formatUsd(costUsd);
});

const unpricedNote = computed(() => {
	const { calls, unpricedCalls } = props.totals;
	if (unpricedCalls === 0 || unpricedCalls === calls) return undefined;
	return i18n.baseText('modelUsage.summary.unpricedCalls', {
		adjustToNumber: unpricedCalls,
		interpolate: { count: formatCount(unpricedCalls) },
	});
});

const cards = computed(() => [
	{ key: 'cost', label: i18n.baseText('modelUsage.summary.cost'), value: cost.value },
	{
		key: 'calls',
		label: i18n.baseText('modelUsage.summary.calls'),
		value: formatCount(props.totals.calls),
	},
	{
		key: 'inputTokens',
		label: i18n.baseText('modelUsage.summary.inputTokens'),
		value: formatCompact(props.totals.inputTokens),
	},
	{
		key: 'outputTokens',
		label: i18n.baseText('modelUsage.summary.outputTokens'),
		value: formatCompact(props.totals.outputTokens),
	},
]);
</script>

<template>
	<ul
		:class="[$style.summary, { [$style.refreshing]: refreshing }]"
		data-test-id="model-usage-summary"
	>
		<li v-for="card in cards" :key="card.key" :class="$style.tile">
			<N8nText step="xs" color="text-base">{{ card.label }}</N8nText>
			<N8nText
				tag="span"
				step="xl"
				bold
				color="text-dark"
				:class="$style.value"
				:data-test-id="`model-usage-summary-${card.key}`"
			>
				{{ card.value }}
			</N8nText>
			<N8nText
				v-if="card.key === 'cost' && unpricedNote"
				step="xs"
				color="text-light"
				data-test-id="model-usage-summary-unpriced"
			>
				{{ unpricedNote }}
			</N8nText>
		</li>
	</ul>
</template>

<style lang="scss" module>
/* One panel, with a line between the totals. */
.summary {
	display: grid;
	grid-template-columns: repeat(
		auto-fit,
		minmax(calc(var(--spacing--4xl) + var(--spacing--xl)), 1fr)
	);
	margin: 0;
	padding: 0;
	list-style: none;
	border: var(--border);
	border-radius: var(--radius);
	background-color: var(--background--surface);
	overflow: hidden;
}

.tile {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	padding: var(--spacing--md) var(--spacing--lg);
	border-inline-start: var(--border);

	&:first-child {
		border-inline-start: 0;
	}
}

/* Each digit keeps one width, so the numbers do not shift when they change. */
.value {
	font-variant-numeric: tabular-nums;
}

/* Keeps the old numbers readable while new ones load. */
.refreshing {
	opacity: 0.6;
}
</style>
