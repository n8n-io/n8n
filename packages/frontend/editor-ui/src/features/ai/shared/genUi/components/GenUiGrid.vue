<script setup lang="ts">
withDefaults(
	defineProps<{
		columns?: 1 | 2 | 3;
		gap?: 'xs' | 'sm' | 'md';
	}>(),
	{
		columns: 2,
		gap: 'sm',
	},
);
</script>

<template>
	<div :class="[$style.grid, $style[`cols-${columns}`], $style[`gap-${gap}`]]">
		<slot />
	</div>
</template>

<style lang="scss" module>
.grid {
	display: grid;
	min-width: 0;
}

.cols-1 {
	grid-template-columns: minmax(0, 1fr);
}

.cols-2 {
	grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
}

.cols-3 {
	grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
}

.gap-xs {
	gap: var(--spacing--2xs);
}

.gap-sm {
	gap: var(--spacing--xs);
}

.gap-md {
	gap: var(--spacing--md);
}
</style>
