<script setup lang="ts">
import { computed } from 'vue';

import Icon from '@n8n/design-system/components/N8nIcon/Icon.vue';

import type { ComboboxIcon } from './Combobox.types';

defineOptions({ name: 'ComboboxLeadingIcon' });

const props = defineProps<{
	/** Icon name, or an icon or emoji object. */
	icon: ComboboxIcon;
}>();

const emoji = computed(() =>
	typeof props.icon === 'object' && props.icon.type === 'emoji' ? props.icon.value : undefined,
);

const iconName = computed(() => {
	if (typeof props.icon === 'string') return props.icon;
	if (props.icon.type === 'icon') return props.icon.value;
	return undefined;
});

const iconColor = computed(() =>
	typeof props.icon === 'object' && props.icon.type === 'icon' ? props.icon.color : undefined,
);
</script>

<template>
	<span v-if="emoji" :class="$style.emoji">{{ emoji }}</span>
	<Icon v-else-if="iconName" :icon="iconName" :color="iconColor" size="large" />
</template>

<style module lang="scss">
.emoji {
	font-size: var(--font-size--sm);
	line-height: var(--line-height--xs);
}
</style>
