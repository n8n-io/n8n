<script lang="ts" setup>
import type { IconButtonProps } from '../../types/button';
import N8nButton from '../N8nButton';

defineOptions({
	name: 'N8nIconButton',
	inheritAttrs: false,
});

const props = withDefaults(defineProps<IconButtonProps>(), {
	size: 'medium',
	loading: false,
	disabled: false,
	iconOnly: true,
});

const slots = defineSlots<{
	/** Custom icon content. Overrides the `icon` prop when provided. */
	icon?: () => unknown;
}>();
</script>

<template>
	<N8nButton v-bind="{ ...$attrs, ...props }">
		<template v-if="slots.icon" #icon>
			<slot name="icon" />
		</template>
	</N8nButton>
</template>
