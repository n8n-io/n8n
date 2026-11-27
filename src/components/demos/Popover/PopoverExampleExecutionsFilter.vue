<script setup lang="ts">
import { computed, ref } from 'vue';
import { N8nButton, N8nOption, N8nPopover, N8nSelect } from '@n8n/design-system';

const workflows = [
	{ id: 'all', name: 'All workflows' },
	{ id: '1', name: 'Lead enrichment' },
	{ id: '2', name: 'Weekly report' },
];

const statuses = [
	{ id: 'all', name: 'Any status' },
	{ id: 'error', name: 'Failed' },
	{ id: 'success', name: 'Succeeded' },
	{ id: 'running', name: 'Running' },
	{ id: 'waiting', name: 'Waiting' },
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
			<div class="form">
				<div class="group">
					<label for="popover-example-workflow">Workflows</label>
					<N8nSelect id="popover-example-workflow" v-model="workflowId" :teleported="false">
						<N8nOption v-for="item in workflows" :key="item.id" :label="item.name" :value="item.id" />
					</N8nSelect>
				</div>
				<div class="group">
					<label for="popover-example-status">Status</label>
					<N8nSelect id="popover-example-status" v-model="status" :teleported="false">
						<N8nOption v-for="item in statuses" :key="item.id" :label="item.name" :value="item.id" />
					</N8nSelect>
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

<style scoped>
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
	color: var(--color--text);
}
</style>
