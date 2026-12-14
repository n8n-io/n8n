<script lang="ts" setup>
import { reactiveOmit, reactivePick } from '@vueuse/core';
import { ElColorPicker } from 'element-plus';
import { computed, onMounted, onUpdated, ref, useAttrs, useCssModule, useTemplateRef } from 'vue';

import { uid } from '../../utils';
import N8nInput from '../N8nInput';

export type ColorPickerProps = {
	disabled?: boolean;
	size?: 'small' | 'large';
	showAlpha?: boolean;
	colorFormat?: 'hex' | 'rgb' | 'hsl' | 'hsv';
	popperClass?: string;
	predefine?: string[];
	modelValue?: string;
	showInput?: boolean;
	name?: string;
};

defineOptions({ name: 'N8nColorPicker', inheritAttrs: false });
const props = withDefaults(defineProps<ColorPickerProps>(), {
	disabled: false,
	size: 'large',
	showAlpha: false,
	colorFormat: 'hex',
	popperClass: '',
	predefine: undefined,
	modelValue: undefined,
	showInput: true,
	name: uid('color-picker'),
});

const fieldAttrKeys = [
	'id',
	'aria-labelledby',
	'aria-invalid',
	'aria-describedby',
	'aria-required',
] as const;
const attrs = useAttrs();
const fieldAttrs = reactivePick(attrs, ...fieldAttrKeys);
function getFieldAttrs() {
	return { ...fieldAttrs, id: typeof attrs.id === 'string' ? attrs.id : undefined };
}
const rootAttrs = reactiveOmit(attrs, ...fieldAttrKeys);
const root = useTemplateRef<HTMLElement>('root');
const styles = useCssModule();

// Element Plus does not forward ARIA attributes through the picker's tooltip.
function syncPickerAttrs() {
	const picker = root.value?.querySelector('[role="button"]');
	if (!picker) return;
	picker.classList.add(styles.picker);
	for (const key of fieldAttrKeys) {
		if (key === 'id' || key === 'aria-required') continue;
		const value = props.showInput ? undefined : attrs[key];
		if (typeof value === 'string' || typeof value === 'boolean') {
			picker.setAttribute(key, String(value));
		} else {
			picker.removeAttribute(key);
		}
	}
}
onMounted(syncPickerAttrs);
onUpdated(syncPickerAttrs);

const color = ref(props.modelValue);
const colorPickerProps = computed(() => {
	const { showInput, modelValue, size, ...rest } = props;
	return rest;
});

const emit = defineEmits<{
	'update:modelValue': [value: string | null];
	change: [value: string | null];
	'active-change': [value: string | null];
}>();

const onChange = (value: string | null) => {
	emit('change', value);
};

const onInput = (value: string) => {
	color.value = value;
};

const onActiveChange = (value: string | null) => {
	emit('active-change', value);
};

const onColorSelect = (value: string | null) => {
	emit('update:modelValue', value);
};
</script>

<template>
	<span ref="root" v-bind="rootAttrs" :class="['n8n-color-picker', $style.component]">
		<ElColorPicker
			v-bind="colorPickerProps"
			:id="showInput ? undefined : getFieldAttrs().id"
			:model-value="modelValue"
			:size="props.size"
			@change="onChange"
			@active-change="onActiveChange"
			@update:model-value="onColorSelect"
		/>
		<N8nInput
			v-if="showInput"
			v-bind="getFieldAttrs()"
			:class="$style.input"
			:disabled="props.disabled"
			:size="props.size"
			:model-value="color"
			:name="name"
			type="text"
			@update:model-value="onInput"
		/>
	</span>
</template>

<style lang="scss" module>
@use '../../css/mixins/input' as input-mixin;

.component {
	display: inline-flex;
	align-items: center;
}

.picker[aria-invalid='true'] {
	@include input-mixin.invalid-variables;

	:global(.el-color-picker__trigger) {
		border-color: var(--input--border-color);
	}
}

.input {
	margin-left: var(--spacing--3xs);
	--input--color--background: light-dark(var(--color--neutral-white), var(--color--neutral-950));
}
</style>

<style lang="scss" scoped>
:deep(.el-color-picker) {
	.el-color-picker__empty,
	.el-color-picker__icon {
		display: none;
	}
}
</style>
