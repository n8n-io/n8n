<script lang="ts" setup>
defineOptions({ name: 'N8nCount' });

defineProps<{
	/** The number to show, such as the number of items behind a tab. */
	count: number;
}>();
</script>

<template>
	<span :class="['n8n-count', $style.count]">{{ count }}</span>
</template>

<style lang="scss" module>
/** A compact, filled count with a fixed height and centered text. */
.count {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	height: calc(var(--spacing--sm) + var(--spacing--5xs));
	padding-inline: var(--spacing--4xs);
	border: 1px solid transparent;
	border-radius: var(--radius--2xs);
	background: light-dark(var(--color--neutral-200), var(--color--neutral-700));
	color: var(--text-color--subtle);
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--bold);
	font-family: var(--font-family--monospace);
	line-height: var(--line-height--xs);
	/* Equal-width digits keep a single-digit count close to square. */
	font-variant-numeric: tabular-nums;
	white-space: nowrap;
	user-select: none;
}
</style>
