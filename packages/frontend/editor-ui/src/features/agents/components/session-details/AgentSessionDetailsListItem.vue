<script setup lang="ts">
defineSlots<{
	/** The start of the row: an icon and a label. **/
	default(): unknown;
	/** The end of the row: a value or an action. **/
	action?(): unknown;
}>();
</script>

<template>
	<li :class="$style.item">
		<span :class="$style.content">
			<slot />
		</span>
		<span v-if="$slots.action" :class="$style.action">
			<slot name="action" />
		</span>
	</li>
</template>

<style module lang="scss">
@use '@n8n/design-system/css/mixins/utils';

.item {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	min-height: var(--height--sm);
	padding-inline: var(--spacing--2xs);
	border-radius: var(--radius);
	font-size: var(--font-size--sm);
	line-height: 1;
	color: var(--text-color);
	font-variant-numeric: tabular-nums;
	user-select: none;
}

.content {
	display: flex;
	flex: 1;
	align-items: center;
	gap: var(--spacing--2xs);
	min-width: 0;

	> * {
		flex-shrink: 0;
	}

	/** The label is last. It shrinks and cuts off with an ellipsis. **/
	> :last-child {
		flex-shrink: 1;
		min-width: 0;
		@include utils.utils-ellipsis;
	}
}

.action {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	margin-inline-start: auto;
	color: var(--text-color--subtler);
}
</style>
