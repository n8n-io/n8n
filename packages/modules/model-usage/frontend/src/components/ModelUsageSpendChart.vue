<script setup lang="ts">
import type { ModelUsageDay, ModelUsageRangeQueryDto } from '@n8n/api-types';
import { N8nCard, N8nText } from '@n8n/design-system';
import { Bar } from '@n8n/design-system/charts';
import { useI18n } from '@n8n/i18n';
import { useCssVar } from '@vueuse/core';
import type { ChartData, ChartOptions, TooltipItem } from 'chart.js';
import { computed } from 'vue';

import { formatCount, formatUsd, formatUtcDay } from '../model-usage.format';

/** The estimated cost of each UTC day of the range. */
const props = defineProps<{
	/** The days with calls. The server leaves out the days without calls. */
	days: ModelUsageDay[];
	range: ModelUsageRangeQueryDto;
	/** Dims the chart while newer data loads. */
	refreshing?: boolean;
}>();

const i18n = useI18n();

// Read once, like the other charts of the editor.
const colorText = useCssVar('--text-color--subtle', document.body);
const colorTextStrong = useCssVar('--text-color', document.body);
const colorBorder = useCssVar('--border-color', document.body);
const colorGrid = useCssVar('--border-color--subtle', document.body);
const colorSurface = useCssVar('--background--surface', document.body);
// The brand color, as a chart with one series has no other color to tell apart.
const colorBar = useCssVar('--background--brand', document.body);

const DAY_MS = 24 * 60 * 60 * 1000;

/** Each UTC day that the range touches, so a day without calls shows as a gap and not as no day. */
const series = computed((): ModelUsageDay[] => {
	const byDate = new Map(props.days.map((day) => [day.date, day]));
	// `to` is excluded, so the last day is the day of the millisecond before it.
	const first = Date.parse(props.range.from.slice(0, 10));
	const last = Date.parse(new Date(Date.parse(props.range.to) - 1).toISOString().slice(0, 10));
	const result: ModelUsageDay[] = [];
	for (let time = first; time <= last; time += DAY_MS) {
		const date = new Date(time).toISOString().slice(0, 10);
		result.push(
			byDate.get(date) ?? {
				date,
				calls: 0,
				unpricedCalls: 0,
				inputTokens: 0,
				outputTokens: 0,
				cacheReadTokens: 0,
				costUsd: 0,
			},
		);
	}
	return result;
});

const data = computed<ChartData<'bar'>>(() => ({
	labels: series.value.map((day) => formatUtcDay(day.date)),
	datasets: [
		{
			label: i18n.baseText('modelUsage.chart.cost'),
			data: series.value.map((day) => day.costUsd),
			backgroundColor: colorBar.value,
			borderRadius: 4,
			maxBarThickness: 32,
		},
	],
}));

const options = computed<ChartOptions<'bar'>>(() => ({
	responsive: true,
	maintainAspectRatio: false,
	animation: false,
	plugins: {
		legend: { display: false },
		tooltip: {
			backgroundColor: colorSurface.value,
			titleColor: colorTextStrong.value,
			bodyColor: colorTextStrong.value,
			borderColor: colorBorder.value,
			borderWidth: 1,
			padding: 12,
			callbacks: {
				label: (item: TooltipItem<'bar'>) => {
					// A day of only calls without a price has no known cost, as in the summary.
					const day = series.value[item.dataIndex];
					if (day && day.calls > 0 && day.unpricedCalls === day.calls) {
						return i18n.baseText('modelUsage.cost.unknown');
					}
					return formatUsd(Number(item.raw));
				},
				afterLabel: (item: TooltipItem<'bar'>) => {
					const day = series.value[item.dataIndex];
					if (!day) return [];
					const lines = [
						i18n.baseText('modelUsage.chart.calls', {
							adjustToNumber: day.calls,
							interpolate: { count: formatCount(day.calls) },
						}),
					];
					if (day.unpricedCalls > 0) {
						lines.push(
							i18n.baseText('modelUsage.summary.unpricedCalls', {
								adjustToNumber: day.unpricedCalls,
								interpolate: { count: formatCount(day.unpricedCalls) },
							}),
						);
					}
					return lines;
				},
			},
		},
	},
	scales: {
		x: {
			grid: { display: false },
			ticks: { color: colorText.value, maxRotation: 0, autoSkip: true },
		},
		y: {
			beginAtZero: true,
			border: { display: false },
			grid: { color: colorGrid.value },
			ticks: {
				color: colorText.value,
				// Chart.js names this option `callback`.
				// eslint-disable-next-line id-denylist
				callback: (value: string | number) => formatUsd(Number(value)),
			},
		},
	},
}));
</script>

<template>
	<N8nCard
		:class="[$style.card, { [$style.refreshing]: refreshing }]"
		data-test-id="model-usage-chart"
	>
		<N8nText tag="h2" step="md" bold color="text-dark">
			{{ i18n.baseText('modelUsage.chart.title') }}
		</N8nText>
		<N8nText step="xs" color="text-light">{{ i18n.baseText('modelUsage.chart.utcDays') }}</N8nText>
		<!-- A canvas has no text, so screen readers get the title. The tooltips give the values. -->
		<div :class="$style.chart" role="img" :aria-label="i18n.baseText('modelUsage.chart.title')">
			<Bar :data="data" :options="options" />
		</div>
	</N8nCard>
</template>

<style lang="scss" module>
.card {
	--n8n--card-body--gap: var(--spacing--2xs);
}

.chart {
	height: var(--spacing--5xl);
}

/* Keeps the old chart readable while new data loads. */
.refreshing {
	opacity: 0.6;
}
</style>
