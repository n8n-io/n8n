<script setup lang="ts">
import { N8nCard, N8nIcon, N8nText } from '@n8n/design-system';

const stats = [
	{ label: 'Executions', value: '1,284' },
	{ label: 'Failed', value: '12' },
	{ label: 'Avg. time', value: '1.4s' },
];
</script>

<template>
	<N8nCard :class="$style.card">
		<div :class="$style.title">
			<N8nIcon icon="chart-column" size="large" />
			<N8nText tag="h3" bold>Last 7 days</N8nText>
		</div>
		<dl :class="$style.stats">
			<div v-for="stat in stats" :key="stat.label" :class="$style.stat">
				<N8nText tag="dt" size="small" color="text-light">{{ stat.label }}</N8nText>
				<N8nText tag="dd" size="large" bold>{{ stat.value }}</N8nText>
			</div>
		</dl>
	</N8nCard>
</template>

<style module lang="scss">
.card {
	max-width: 400px;
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.stats {
	display: grid;
	grid-template-columns: repeat(3, 1fr);
	gap: var(--spacing--xs);
	margin: 0;
}

.stat {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);

	dd {
		margin: 0;
	}
}
</style>
