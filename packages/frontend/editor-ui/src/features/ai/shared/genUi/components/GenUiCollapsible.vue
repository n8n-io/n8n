<script setup lang="ts">
import { N8nCollapsiblePanel } from '@n8n/design-system';
import { ref } from 'vue';

const props = withDefaults(
	defineProps<{
		title: string;
		defaultOpen?: boolean;
	}>(),
	{
		defaultOpen: false,
	},
);

const isOpen = ref(props.defaultOpen);
</script>

<template>
	<N8nCollapsiblePanel v-model="isOpen" :title="title" data-test-id="gen-ui-collapsible">
		<div :class="$style.body">
			<slot />
		</div>
	</N8nCollapsiblePanel>
</template>

<style lang="scss" module>
.body {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	min-width: 0;
}
</style>
