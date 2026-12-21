<script setup lang="ts">
import { N8nAvatar, N8nText } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.row">
		<N8nAvatar first-name="Alex" last-name="Morgan" size="xsmall" />
		<N8nText size="small" color="text-dark">Alex Morgan</N8nText>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}
</style>
