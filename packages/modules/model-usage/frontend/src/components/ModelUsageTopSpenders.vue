<script setup lang="ts">
import type {
	ModelUsageGroup,
	ModelUsageSummaryResponse,
	ModelUsageTopGroup,
} from '@n8n/api-types';
import { N8nCard, N8nText } from '@n8n/design-system';
import { type BaseTextKey, useI18n } from '@n8n/i18n';

import { formatCount, formatUsd } from '../model-usage.format';

/** The five most expensive entries of each group in the range. */
defineProps<{
	top: ModelUsageSummaryResponse['top'];
	/** Dims the lists while newer data loads. */
	refreshing?: boolean;
}>();

const i18n = useI18n();

/** The groups in the order of the page, each with its title. */
const GROUPS: Array<{ key: ModelUsageTopGroup; titleKey: BaseTextKey }> = [
	{ key: 'workflow', titleKey: 'modelUsage.top.workflows' },
	{ key: 'agent', titleKey: 'modelUsage.top.agents' },
	{ key: 'user', titleKey: 'modelUsage.top.users' },
	{ key: 'credential', titleKey: 'modelUsage.top.credentials' },
	{ key: 'model', titleKey: 'modelUsage.top.models' },
];

/** The name of an entry. The server gives no name for agents, for keys n8n pays for, or for deleted targets. */
function labelOf(group: ModelUsageTopGroup, entry: ModelUsageGroup): string {
	if (entry.key === 'managed:aiGateway') return i18n.baseText('modelUsage.top.gatewayCredits');
	if (entry.key === 'managed:assistant') return i18n.baseText('modelUsage.source.assistant');
	if (entry.label) return entry.label;
	if (group === 'agent') {
		return i18n.baseText('modelUsage.top.agent', { interpolate: { id: entry.key } });
	}
	return i18n.baseText('modelUsage.top.deleted');
}

/** A cost of only calls without a price is unknown. */
function costOf(entry: ModelUsageGroup): string {
	if (entry.calls > 0 && entry.unpricedCalls === entry.calls) {
		return i18n.baseText('modelUsage.cost.unknown');
	}
	return formatUsd(entry.costUsd);
}
</script>

<template>
	<section
		:class="[$style.groups, { [$style.refreshing]: refreshing }]"
		data-test-id="model-usage-top"
	>
		<N8nCard
			v-for="group in GROUPS"
			:key="group.key"
			:class="$style.card"
			:data-test-id="`model-usage-top-${group.key}`"
		>
			<N8nText tag="h3" step="sm" bold color="text-dark">
				{{ i18n.baseText(group.titleKey) }}
			</N8nText>
			<ol v-if="top[group.key].length > 0" :class="$style.list">
				<li v-for="entry in top[group.key]" :key="entry.key" :class="$style.entry">
					<N8nText
						step="sm"
						color="text-dark"
						:class="$style.label"
						:title="labelOf(group.key, entry)"
					>
						{{ labelOf(group.key, entry) }}
					</N8nText>
					<N8nText step="sm" color="text-dark" :class="$style.number">{{ costOf(entry) }}</N8nText>
					<N8nText step="xs" color="text-light" :class="$style.calls">
						{{
							i18n.baseText('modelUsage.chart.calls', {
								adjustToNumber: entry.calls,
								interpolate: { count: formatCount(entry.calls) },
							})
						}}
					</N8nText>
				</li>
			</ol>
			<N8nText v-else step="sm" color="text-light">
				{{ i18n.baseText('modelUsage.top.none') }}
			</N8nText>
		</N8nCard>
	</section>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/utils';

.groups {
	display: grid;
	/* 216px, so the five groups fit one row on a common laptop screen. */
	grid-template-columns: repeat(
		auto-fit,
		minmax(calc(var(--spacing--4xl) + var(--spacing--3xl) + var(--spacing--lg)), 1fr)
	);
	gap: var(--spacing--sm);
}

.card {
	--n8n--card-body--gap: var(--spacing--xs);
}

/* The grid makes the cards one height. A card centers its content, so it starts at the top here. */
.groups .card {
	align-items: flex-start;
}

.list {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin: 0;
	padding: 0;
	list-style: none;
}

.entry {
	display: grid;
	grid-template-columns: minmax(0, 1fr) auto;
	column-gap: var(--spacing--xs);
}

.label {
	@include utils.utils-ellipsis;
}

/* Each digit keeps one width, so the costs line up. */
.number {
	font-variant-numeric: tabular-nums;
}

.calls {
	grid-column: 1 / -1;
}

.refreshing {
	opacity: 0.6;
}
</style>
