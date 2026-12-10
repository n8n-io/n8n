<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
	defineProps<{
		direction?: 'vertical' | 'horizontal';
		gap?: 'xs' | 'sm' | 'md';
		align?: 'start' | 'center' | 'end' | 'stretch';
		justify?: 'start' | 'center' | 'end' | 'between';
		wrap?: boolean;
	}>(),
	{
		direction: 'vertical',
		gap: 'sm',
		align: 'stretch',
		justify: 'start',
		wrap: false,
	},
);

const shouldWrap = computed(() => props.wrap || props.direction === 'horizontal');
</script>

<template>
	<div
		:class="[
			$style.stack,
			$style[`dir-${direction}`],
			$style[`gap-${gap}`],
			$style[`align-${align}`],
			$style[`justify-${justify}`],
			shouldWrap && $style.wrap,
		]"
	>
		<slot />
	</div>
</template>

<style lang="scss" module>
.stack {
	display: flex;
	min-width: 0;
}

.dir-vertical {
	flex-direction: column;
}

.dir-horizontal {
	flex-direction: row;
}

.wrap {
	flex-wrap: wrap;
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

.align-start {
	align-items: flex-start;
}

.align-center {
	align-items: center;
}

.align-end {
	align-items: flex-end;
}

.align-stretch {
	align-items: stretch;
}

.justify-start {
	justify-content: flex-start;
}

.justify-center {
	justify-content: center;
}

.justify-end {
	justify-content: flex-end;
}

.justify-between {
	justify-content: space-between;
}
</style>
