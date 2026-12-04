<script setup lang="ts">
import { N8nAvatar, N8nText } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.info">
		<N8nAvatar first-name="Priya" last-name="Shah" />
		<div :class="$style.text">
			<N8nText size="small" color="text-dark">Priya Shah</N8nText>
			<N8nText size="xsmall" color="text-light">priya.shah@acme.com</N8nText>
		</div>
	</div>
</template>

<style module lang="scss">
.info {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.text {
	display: flex;
	flex-direction: column;
}
</style>
