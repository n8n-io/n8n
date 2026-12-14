<script setup lang="ts">
import { injectNumberFieldRootContext } from 'reka-ui';
import { computed } from 'vue';

import Icon from '@n8n/design-system/components/N8nIcon/Icon.vue';

import N8nTooltip from '../N8nTooltip';

const { label } = defineProps<{ label: string }>();

const root = injectNumberFieldRootContext();

const hasValue = computed(() => {
	const value = root.modelValue.value;
	return typeof value === 'number' && !Number.isNaN(value);
});

const isVisible = computed(() => hasValue.value && !root.disabled.value && !root.readonly.value);

function clear() {
	root.inputEl.value?.focus();
	root.applyInputValue('');
}
</script>

<template>
	<N8nTooltip v-if="isVisible" :content="label" placement="top" as-child>
		<button
			type="button"
			tabindex="-1"
			:class="$style.clearButton"
			:aria-label="label"
			@mousedown.prevent
			@click="clear"
		>
			<Icon icon="x" size="small" />
		</button>
	</N8nTooltip>
</template>

<style lang="scss" module>
.clearButton {
	display: flex;
	align-items: center;
	justify-content: center;
	flex-shrink: 0;
	padding: 0 var(--input--padding) 0 0;
	border: none;
	background: transparent;
	color: var(--color--text--tint-1);
	cursor: pointer;
	transition: color 0.2s;

	&:hover {
		color: var(--color--text--shade-1);
	}

	&:focus {
		outline: none;
	}
}
</style>
