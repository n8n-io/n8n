<script setup lang="ts">
import { N8nAvatar, N8nButton, N8nIcon } from '@n8n/design-system';
</script>

<template>
	<div :class="$style.row">
		<N8nButton variant="ghost" size="large">
			<N8nAvatar first-name="Alex" last-name="Morgan" size="xxsmall" />
			<span>Alex Morgan</span>
			<N8nIcon icon="chevrons-up-down" size="large" :class="$style.chevron" />
		</N8nButton>
		<N8nButton variant="ghost" size="xlarge" icon-only aria-label="Alex Morgan">
			<N8nAvatar first-name="Alex" last-name="Morgan" size="small" />
		</N8nButton>
	</div>
</template>

<style module lang="scss">
.row {
	display: flex;
	align-items: center;
	gap: var(--spacing--lg);
}

.chevron {
	color: var(--text-color--subtler);
}
</style>
