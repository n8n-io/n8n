<script setup lang="ts">
import { N8nButton, N8nPopover, N8nText } from '@n8n/design-system';

const executions = Array.from({ length: 20 }, function createExecution(_, index) {
	return { id: 1200 - index, status: index % 4 === 0 ? 'Error' : 'Success' };
});
</script>

<template>
	<N8nPopover width="240px" max-height="200px" scroll-type="always">
		<template #trigger>
			<N8nButton variant="outline" label="Recent executions" />
		</template>
		<template #content>
			<ul :class="$style.list">
				<li v-for="execution in executions" :key="execution.id" :class="$style.item">
					<N8nText size="small">#{{ execution.id }}</N8nText>
					<N8nText size="small" :color="execution.status === 'Error' ? 'danger' : 'success'">
						{{ execution.status }}
					</N8nText>
				</li>
			</ul>
		</template>
	</N8nPopover>
</template>

<style module>
.list {
	margin: 0;
	padding: var(--spacing--2xs) var(--spacing--xs);
	list-style: none;
}

.item {
	display: flex;
	justify-content: space-between;
	padding: var(--spacing--4xs) 0;
}
</style>
