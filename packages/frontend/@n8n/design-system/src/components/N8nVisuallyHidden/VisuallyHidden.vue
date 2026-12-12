<script setup lang="ts">
import { Primitive } from 'reka-ui';
import type { CSSProperties } from 'vue';

defineProps<{
	/** Apply the hidden styles to the single child instead of a wrapper `span`. */
	asChild?: boolean;
}>();

defineSlots<{
	/** Content that screen readers announce but that is not visible. */
	default?: () => unknown;
}>();

/**
 * Reka's `VisuallyHidden` (2.5.0) sets `aria-hidden` by default, which hides
 * the content from screen readers too. So we apply the styles ourselves.
 * They are inline, not a class: with `asChild` they go on the child, and a
 * class could lose to the child's own class rules.
 */
const hiddenStyle: CSSProperties = {
	position: 'absolute',
	border: 0,
	width: '1px',
	height: '1px',
	padding: 0,
	margin: '-1px',
	overflow: 'hidden',
	clip: 'rect(0, 0, 0, 0)',
	clipPath: 'inset(50%)',
	whiteSpace: 'nowrap',
	wordWrap: 'normal',
};
</script>

<template>
	<Primitive as="span" :as-child="asChild" :style="hiddenStyle">
		<slot />
	</Primitive>
</template>
