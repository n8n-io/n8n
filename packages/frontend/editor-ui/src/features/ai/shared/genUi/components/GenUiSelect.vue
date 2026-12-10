<script setup lang="ts">
import { useStateStore } from '@json-render/vue';
import { N8nSelect2, N8nText } from '@n8n/design-system';
import { computed, ref } from 'vue';

const props = defineProps<{
	label?: string;
	placeholder?: string;
	value?: string;
	options: Array<{ label: string; value: string }>;
	bindingPath?: string;
	disabled?: boolean;
	onChange?: () => void;
}>();

const stateStore = useStateStore();
const localValue = ref<string | undefined>(undefined);

const currentValue = computed(() => props.value ?? localValue.value);

const items = computed(() =>
	props.options.map((option) => ({
		label: option.label,
		value: option.value,
	})),
);

function onUpdate(nextValue: string | number | undefined) {
	if (nextValue === undefined) return;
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
	<div :class="$style.field" data-test-id="gen-ui-select">
		<N8nText v-if="label" step="xs" bold>{{ label }}</N8nText>
		<N8nSelect2
			:model-value="currentValue"
			:items="items"
			:placeholder="placeholder"
			:disabled="disabled"
			size="small"
			@update:model-value="onUpdate"
		/>
	</div>
</template>

<style lang="scss" module>
.field {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--3xs);
	min-width: 0;
}
</style>
