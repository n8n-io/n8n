<script setup lang="ts">
import { N8nButton, N8nCard, N8nHeading, N8nIcon, N8nText } from '@n8n/design-system';
</script>

<template>
	<N8nCard :class="$style.card">
		<div :class="$style.content">
			<N8nIcon icon="circle-alert" size="xlarge" color="text-light" />
			<N8nHeading tag="h2" size="xlarge" align="center" color="text-dark">
				Workflow not found
			</N8nHeading>
			<N8nText tag="p" color="text-base" align="center">
				We couldn’t find the workflow you were looking for. Make sure you have the correct URL.
			</N8nText>
			<N8nButton variant="outline">Go to overview</N8nButton>
		</div>
	</N8nCard>
</template>

<style module lang="scss">
.card {
	--card--padding: var(--spacing--xl);
	max-width: 400px;
}

.content {
	display: flex;
	flex-direction: column;
	align-items: center;
	gap: var(--spacing--xs);
	width: 100%;
}
</style>
