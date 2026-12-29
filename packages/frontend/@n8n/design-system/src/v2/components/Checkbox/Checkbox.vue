<script setup lang="ts">
import { reactivePick } from '@vueuse/core';
import { CheckboxIndicator, CheckboxRoot, Label, Primitive, useForwardProps } from 'reka-ui';
import { computed, useAttrs, useId, useModel } from 'vue';

import type { CheckboxEmits, CheckboxProps, CheckboxSlots } from './Checkbox.types';
import Icon from '../../../components/N8nIcon/Icon.vue';

defineOptions({ inheritAttrs: false });

// The model is declared without `defineModel`, because its types reject a default of `undefined`.
// With the default `undefined`, Vue does not cast a missing value to `false`,
// so the checkbox stays uncontrolled and uses `defaultValue`.
const props = withDefaults(defineProps<CheckboxProps>(), {
	modelValue: undefined,
});
const slots = defineSlots<CheckboxSlots>();
const emit = defineEmits<CheckboxEmits>();
const uuid = computed(() => props.id ?? useId());

const rootProps = useForwardProps(reactivePick(props, 'required', 'value', 'defaultValue'));

const modelValue = useModel(props, 'modelValue');
const computedValue = computed(() => (props.indeterminate ? 'indeterminate' : modelValue.value));

const attrs = useAttrs();
const getRootAttrs = () => {
	const rootAttrs = { ...attrs };
	delete rootAttrs.class;
	return rootAttrs;
};

function onUpdate(value: boolean | 'indeterminate') {
	// @ts-expect-error - 'target' does not exist in type 'EventInit'
	emit('change', new Event('change', { target: { value } }));
	modelValue.value = value === 'indeterminate' ? false : value;
}
</script>

<template>
	<Primitive :as :class="[$style.checkbox, attrs.class]" :data-disabled="disabled ? '' : undefined">
		<CheckboxRoot
			:id="uuid"
			v-bind="{ ...rootProps, ...getRootAttrs() }"
			:model-value="computedValue"
			:name="name"
			:disabled="disabled"
			:class="$style.checkboxRoot"
			@update:model-value="onUpdate"
		>
			<CheckboxIndicator :class="$style.checkboxIndicator">
				<Icon v-if="indeterminate" icon="minus" size="small" />
				<Icon v-else icon="check" size="small" />
			</CheckboxIndicator>
		</CheckboxRoot>
		<Label
			v-if="label || !!slots.label"
			:for="uuid"
			:class="$style.label"
			:data-disabled="disabled ? '' : undefined"
		>
			<slot name="label" :label="label">
				{{ label }}
			</slot>
		</Label>
	</Primitive>
</template>

<style lang="scss" module>
@use '../../../css/mixins/focus';
@use '../../../css/mixins/input' as input-mixin;

.checkbox {
	display: inline-flex;
	flex-direction: row;
	gap: var(--spacing--2xs);
	cursor: pointer;
	color: var(--text-color--inverse);
	&[data-disabled] {
		cursor: not-allowed;
	}
}

.checkboxRoot {
	position: relative;
	background: transparent;
	width: 16px;
	height: 16px;
	border-radius: var(--radius--3xs);
	display: flex;
	align-items: center;
	justify-content: center;
	border: none;
	color: var(--text-color--inverse);
	cursor: inherit;
	flex-shrink: 0;

	&[data-state='unchecked'] {
		border: var(--border);
		border-color: var(--border-color--strong);

		&[data-disabled] {
			border: var(--border);
		}
	}

	&[data-state='checked'],
	&[data-state='indeterminate'] {
		background-color: var(--color--primary);

		&[data-disabled] {
			background: var(--color--foreground);
			color: var(--color--text--tint-1);
		}
	}

	&[aria-invalid='true'] {
		@include input-mixin.invalid-variables;
		border: var(--border);
		border-color: var(--input--border-color);
	}

	&:focus-visible {
		outline: var(--focus--border-width) solid var(--focus--outline-color);
		border-color: var(--focus--border-color);
		z-index: 1;
	}
}

.checkboxIndicator {
	position: absolute;
	display: flex;
	align-items: center;
	justify-content: center;
}

.label {
	flex: 1;
	padding-top: 1px;
	font-size: var(--checkbox--label--font-size, var(--font-size--sm));
	line-height: 1;
	color: var(--color--text--shade-1);
	cursor: inherit;

	&[data-disabled] {
		color: var(--checkbox--label--color--disabled);
	}
}
</style>
