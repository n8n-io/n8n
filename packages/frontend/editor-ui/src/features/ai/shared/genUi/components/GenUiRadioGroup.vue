<script setup lang="ts">
import { useStateStore } from '@json-render/vue';
import { N8nRadioGroup, N8nRadioGroupItem, N8nText } from '@n8n/design-system';
import { computed, ref } from 'vue';

const props = defineProps<{
	label?: string;
	value?: string;
	options: Array<{ label: string; value: string; description?: string }>;
	bindingPath?: string;
	disabled?: boolean;
	onChange?: () => void;
}>();

const stateStore = useStateStore();
const localValue = ref<string | undefined>(undefined);

const currentValue = computed(() => props.value ?? localValue.value);

function onUpdate(nextValue: string | undefined) {
	if (nextValue === undefined) return;

	if (props.bindingPath) {
		stateStore.set(props.bindingPath, nextValue);
	} else {
		localValue.value = nextValue;
	}

	props.onChange?.();
}
</script>

<template>
	<div :class="$style.field" data-test-id="gen-ui-radio-group">
		<N8nText v-if="label" step="xs" bold>{{ label }}</N8nText>
		<N8nRadioGroup :model-value="currentValue" :disabled="disabled" @update:model-value="onUpdate">
			<N8nRadioGroupItem
				v-for="option in options"
				:key="option.value"
				:value="option.value"
				:label="option.label"
				:description="option.description"
			/>
		</N8nRadioGroup>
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
