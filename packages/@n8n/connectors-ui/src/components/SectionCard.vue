<script setup lang="ts">
import { N8nHeading, N8nText } from '@n8n/design-system';

defineProps<{ title?: string; description?: string }>();
</script>

<template>
	<section :class="$style.section">
		<header v-if="title || $slots.actions || $slots.title" :class="$style.header">
			<div :class="$style.titles">
				<slot name="title">
					<N8nHeading tag="h2" size="large">{{ title }}</N8nHeading>
				</slot>
				<N8nText v-if="description" size="small" color="text-light">{{ description }}</N8nText>
			</div>
			<div v-if="$slots.actions" :class="$style.actions">
				<slot name="actions" />
			</div>
		</header>
		<slot />
	</section>
</template>

<style module>
.section {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	padding: var(--spacing--md);
	border: var(--border);
	border-radius: var(--radius--lg);
	background-color: var(--background--surface);
}

.header {
	display: flex;
	align-items: flex-start;
	justify-content: space-between;
	gap: var(--spacing--sm);
}

.titles {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.actions {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
