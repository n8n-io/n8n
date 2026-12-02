<script lang="ts" setup>
import type { ButtonSize, IconButtonProps } from '../../types/button';
import N8nButton from '../N8nButton';

defineOptions({ name: 'N8nIconButton' });
// Name nested prop types so declaration emit uses direct imports.
const props = withDefaults(defineProps<IconButtonProps>(), {
	size: 'medium' satisfies ButtonSize,
	loading: false,
	disabled: false,
	iconOnly: true,
});
</script>

<template>
	<N8nButton v-bind="{ ...$attrs, ...props }" />
</template>
