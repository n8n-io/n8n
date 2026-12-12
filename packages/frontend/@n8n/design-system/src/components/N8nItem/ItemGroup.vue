<script setup lang="ts">
import { computed, provide } from 'vue';

import type { ItemGroupProps, ItemGroupSlots } from './Item.types';
import { itemGroupContextKey } from './ItemGroup.context';

defineOptions({ name: 'N8nItemGroup' });

const props = withDefaults(defineProps<ItemGroupProps>(), {
	as: 'div',
	divider: 'between',
	variant: 'card',
});

defineSlots<ItemGroupSlots>();

provide(itemGroupContextKey, {
	as: computed(() => props.as),
	ownsDividers: computed(() => props.divider === 'between'),
});
</script>

<template>
	<component
		:is="as"
		:class="[$style.group, $style[variant], { [$style.dividers]: divider === 'between' }]"
		:data-divider="divider"
		:data-variant="variant"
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
}

.card {
	border: var(--border-width) solid var(--border-color);
	border-radius: var(--radius--xs);
	background-color: var(--background--surface);
	background-clip: padding-box;
	box-shadow: var(--n8n-item-group--shadow, var(--shadow--xs));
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
	height: var(--border-width);
	background: var(--border-color--subtle);
	pointer-events: none;
}

/* An item with `data-divider="none"` opts out of the divider below it. */
.dividers > [data-item][data-divider='none'] + [data-item]::before {
	display: none;
}

/*
 * An item that paints its own background on hover and focus hides the dividers on both of its
 * edges, so they do not cross that background. That is an item with a link or a button in its
 * title, or an item marked `data-hoverable`.
 */
.dividers
	> [data-item]:is([data-hoverable], :has([data-item-title] :is(a[href], button))):is(
		:hover,
		:focus-within
	) {
	&::before,
	& + [data-item]::before {
		opacity: 0;
	}
}
</style>
