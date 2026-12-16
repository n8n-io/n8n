<script setup lang="ts">
import { N8nIcon, type IconName } from '@n8n/design-system';

// Follows `ProjectPolicyIcon` in the type availability policies module: a module cannot import
// another module. The row draws the border of the tile and clips the fill to it.
const { icon, background } = defineProps<{ icon: IconName; background: string }>();
</script>

<template>
	<span
		:class="$style.icon"
		:style="{ '--limit-policy-icon--background': background }"
		aria-hidden="true"
		data-test-id="limit-policy-icon"
	>
		<N8nIcon :icon="icon" color="text-dark" size="large" />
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
	background-color: var(--limit-policy-icon--background);
}
</style>
