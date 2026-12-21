<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nButton, N8nPopover, N8nSelect2 } from '@n8n/design-system';

const workflows = [
	{ value: 'all', label: 'All workflows' },
	{ value: '1', label: 'Lead enrichment' },
	{ value: '2', label: 'Weekly report' },
];

const statuses = [
	{ value: 'all', label: 'Any status' },
	{ value: 'error', label: 'Failed' },
	{ value: 'success', label: 'Succeeded' },
	{ value: 'running', label: 'Running' },
	{ value: 'waiting', label: 'Waiting' },
];

const workflowId = ref('all');
const status = ref('all');

const activeCount = computed(function countActiveFilters() {
	return [workflowId.value, status.value].filter(function isActive(value) {
		return value !== 'all';
	}).length;
});

/** Sets all filters back to their default values. */
function resetFilters() {
	workflowId.value = 'all';
	status.value = 'all';
}
</script>

<template>
	<N8nPopover side="bottom" align="end" width="320px" show-arrow>
		<template #trigger>
			<N8nButton
				variant="outline"
				icon="funnel"
				:icon-only="activeCount === 0"
				:label="activeCount > 0 ? String(activeCount) : undefined"
				aria-label="Filters"
			/>
		</template>
		<template #content>
			<div :class="$style.form">
				<div :class="$style.group">
					<label for="popover-example-workflow">Workflows</label>
					<N8nSelect2 id="popover-example-workflow" v-model="workflowId" :items="workflows" />
				</div>
				<div :class="$style.group">
					<label for="popover-example-status">Status</label>
					<N8nSelect2 id="popover-example-status" v-model="status" :items="statuses" />
				</div>
				<N8nButton
					v-if="activeCount > 0"
					variant="ghost"
					size="small"
					label="Reset filters"
					@click="resetFilters"
				/>
			</div>
		</template>
	</N8nPopover>
</template>

<style module>
.form {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm);
}

.group {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	width: 100%;
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
}
</style>
