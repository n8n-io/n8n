<script setup lang="ts">
import type { ModelUsageDay } from '@n8n/api-types';
import { N8nCard, N8nText } from '@n8n/design-system';
import { Bar } from '@n8n/design-system/charts';
import { useI18n } from '@n8n/i18n';
import { useCssVar } from '@vueuse/core';
import type { ChartData, ChartOptions, TooltipItem } from 'chart.js';
import { computed } from 'vue';

import { formatCount, formatUsd, formatUtcDay } from '../model-usage.format';

/** The estimated cost of each UTC day with calls. */
const props = defineProps<{
	days: ModelUsageDay[];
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

const data = computed<ChartData<'bar'>>(() => ({
	labels: props.days.map((day) => formatUtcDay(day.date)),
	datasets: [
		{
			label: i18n.baseText('modelUsage.chart.cost'),
			data: props.days.map((day) => day.costUsd),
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
				label: (item: TooltipItem<'bar'>) => formatUsd(Number(item.raw)),
				afterLabel: (item: TooltipItem<'bar'>) => {
					const day = props.days[item.dataIndex];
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
		<div :class="$style.chart">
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
