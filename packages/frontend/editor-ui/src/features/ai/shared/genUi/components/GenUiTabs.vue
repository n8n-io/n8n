<script setup lang="ts">
import { useStateStore } from '@json-render/vue';
import { N8nTabs } from '@n8n/design-system';
import { computed, ref } from 'vue';

const props = defineProps<{
	tabs: Array<{ value: string; label: string }>;
	value?: string;
	bindingPath?: string;
	onChange?: () => void;
}>();

const stateStore = useStateStore();
const localValue = ref<string | undefined>(undefined);

const activeValue = computed(() => props.value ?? localValue.value ?? props.tabs[0]?.value ?? '');

const tabOptions = computed(() =>
	props.tabs.map((tab) => ({
		value: tab.value,
		label: tab.label,
	})),
);

function onSelect(nextValue: string | number) {
	const valueStr = String(nextValue);

	if (props.bindingPath) {
		stateStore.set(props.bindingPath, valueStr);
	} else {
		localValue.value = valueStr;
	}

	props.onChange?.();
}
</script>

<template>
	<div :class="$style.wrapper" data-test-id="gen-ui-tabs">
		<N8nTabs
			:model-value="activeValue"
			:options="tabOptions"
			size="small"
			show-border
			@update:model-value="onSelect"
		/>
		<div v-if="$slots.default" :class="$style.content">
			<slot />
		</div>
	</div>
</template>

<style lang="scss" module>
.wrapper {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	min-width: 0;
}

.content {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	min-width: 0;
}
</style>
