<script setup lang="ts">
import { computed, provide } from 'vue';

import type { ItemGroupProps, ItemGroupSlots } from './Item.types';
import { itemGroupContextKey } from './ItemGroup.context';

defineOptions({ name: 'N8nItemGroup' });

const props = withDefaults(defineProps<ItemGroupProps>(), {
	as: 'div',
	divider: 'between',
});

defineSlots<ItemGroupSlots>();

provide(itemGroupContextKey, { as: computed(() => props.as) });
</script>

<template>
	<component
		:is="as"
		:class="[$style.group, { [$style.dividers]: divider === 'between' }]"
		:data-divider="divider"
	>
		<slot />
	</component>
</template>

<style lang="scss" module>
.group {
	display: flex;
	flex-direction: column;
	width: 100%;
	margin: 0;
	padding: 0;
	list-style: none;
	border: var(--border-width, 1px) solid var(--border-color--subtle);
	border-radius: var(--radius--xs);
	background: var(--background--surface);
	overflow: clip;
}

/*
 * Each item after the first draws a full-width divider on its top edge. The group owns this rule,
 * so the last item never needs to hide its own divider.
 */
.dividers > [data-item] + [data-item]::before {
	content: '';
	position: absolute;
	inset-block-start: 0;
	inset-inline: 0;
	height: 1px;
	background: var(--border-color--subtle);
	pointer-events: none;
}

/*
 * An interactive item paints its own background on hover and focus. Hide the dividers on both
 * of its edges so they do not cross that background.
 */
.dividers > [data-item]:has([data-item-title] :is(a[href], button)):is(:hover, :focus-within) {
	&::before,
	& + [data-item]::before {
		opacity: 0;
	}
}
</style>
