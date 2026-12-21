<script setup lang="ts">
import { N8nAvatar } from '@n8n/design-system';

const sizes = ['xxsmall', 'xsmall', 'small', 'medium', 'large'] as const;
</script>

<template>
	<div :class="$style.row">
		<N8nAvatar
			v-for="size in sizes"
			:key="size"
			first-name="Alex"
			last-name="Morgan"
			:size="size"
		/>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--sm);
}
</style>
