<script setup lang="ts">
import type { TestRunRecord } from '../../evaluation.api';
import { computed, watchEffect } from 'vue';
import { Line } from '@n8n/design-system/charts';
import { useMetricsChart } from '../../composables/useMetricsChart';
import { useI18n } from '@n8n/i18n';

import { N8nSelect2 } from '@n8n/design-system';

const emit = defineEmits<{
	'update:selectedMetric': [value: string];
}>();

const props = defineProps<{
	selectedMetric: string;
	runs: Array<TestRunRecord & { index: number }>;
}>();

const metricsChart = useMetricsChart();
const locale = useI18n();

const availableMetrics = computed(() => {
	return props.runs.reduce((acc, run) => {
		const metricKeys = Object.keys(run.metrics ?? {});
		return [...new Set([...acc, ...metricKeys])];
	}, [] as string[]);
});

const metricItems = computed(() =>
	availableMetrics.value.map((metric) => ({ value: metric, label: metric })),
);

function onMetricChange(value: string | number | undefined) {
	if (typeof value === 'string') emit('update:selectedMetric', value);
}

const filteredRuns = computed(() =>
	props.runs.filter((run) => run.metrics?.[props.selectedMetric] !== undefined),
);

const chartData = computed(() =>
	metricsChart.generateChartData(filteredRuns.value, props.selectedMetric),
);

const chartOptions = computed(() =>
	metricsChart.generateChartOptions({
		metric: props.selectedMetric,
		data: filteredRuns.value,
	}),
);

watchEffect(() => {
	if (props.runs.length > 0 && !props.selectedMetric) {
		emit('update:selectedMetric', availableMetrics.value[0]);
	}
});
</script>

<template>
	<div :class="$style.metricsChartContainer">
		<div :class="$style.chartHeader">
			<N8nSelect2
				:model-value="selectedMetric"
				:items="metricItems"
				:class="$style.metricSelect"
				:placeholder="locale.baseText('evaluation.listRuns.selectMetric')"
				size="small"
				@update:model-value="onMetricChange"
			/>
		</div>
		<div :class="$style.chartWrapper">
			<Line
				:key="selectedMetric"
				:data="chartData"
				:options="chartOptions"
				:class="$style.metricsChart"
			/>
		</div>
	</div>
</template>

<style lang="scss" module>
.metricsChartContainer {
	background: var(--color--background--light-3);
	border-radius: var(--radius--lg);
	border: 1px solid var(--color--foreground);

	.chartHeader {
		padding: var(--spacing--xs) var(--spacing--sm) 0;
	}

	.metricSelect {
		max-width: 15rem;
	}

	.chartWrapper {
		position: relative;
		height: var(--metrics-chart--height, 147px);
		width: 100%;
		padding: var(--spacing--sm);
	}
}
</style>
