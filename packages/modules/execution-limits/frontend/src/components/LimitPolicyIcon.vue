<script setup lang="ts">
import { N8nIcon, type IconName } from '@n8n/design-system';

// Follows `ProjectPolicyIcon` in the type availability policies module: a module cannot import
// another module. The row draws the border of the tile.
const { icon } = defineProps<{ icon: IconName }>();
</script>

<template>
	<span :class="$style.icon" aria-hidden="true" data-test-id="limit-policy-icon">
		<N8nIcon :icon="icon" color="text-base" size="large" />
	</span>
</template>

<style module lang="scss">
.icon {
	display: inline-flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: var(--height--xl);
	height: var(--height--xl);
}
</style>
