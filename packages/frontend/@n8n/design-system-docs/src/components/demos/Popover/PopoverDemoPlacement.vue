<script setup lang="ts">
import { N8nButton, N8nPopover } from '@n8n/design-system';

const sides = ['top', 'right', 'bottom', 'left'] as const;
</script>

<template>
	<div :class="$style.row">
		<N8nPopover v-for="side in sides" :key="side" :side="side" align="center" show-arrow>
			<template #trigger>
				<N8nButton variant="outline" size="small" :label="side" />
			</template>
			<template #content>
				<div :class="$style.content">side="{{ side }}"</div>
			</template>
		</N8nPopover>
	</div>
</template>

<style module>
.row {
	display: flex;
	gap: var(--spacing--2xs);
}

.content {
	padding: var(--spacing--xs);
	font-size: var(--font-size--2xs);
}
</style>
