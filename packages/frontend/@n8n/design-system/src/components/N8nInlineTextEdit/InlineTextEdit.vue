<script lang="ts" setup>
import { useElementSize } from '@vueuse/core';
import { EditableArea, EditableInput, EditablePreview, EditableRoot } from 'reka-ui';
import { computed, ref, useAttrs, useTemplateRef, watchEffect } from 'vue';

defineOptions({ inheritAttrs: false });

const INPUT_ARIA_ATTRS = new Set(['aria-invalid', 'aria-describedby']);

type Props = {
	modelValue: string;
	readOnly?: boolean;
	maxLength?: number;
	maxWidth?: number | string;
	minWidth?: number;
	placeholder?: string;
	disabled?: boolean;
};

const props = withDefaults(defineProps<Props>(), {
	readOnly: false,
	maxLength: 100,
	maxWidth: 200,
	minWidth: 64,
	placeholder: 'Enter text...',
});

const emit = defineEmits<{
	'update:model-value': [value: string];
}>();

const attrs = useAttrs();
const getRootAttrs = () =>
	Object.fromEntries(Object.entries(attrs).filter(([key]) => !INPUT_ARIA_ATTRS.has(key)));
const getInputAriaAttrs = () =>
	Object.fromEntries(Object.entries(attrs).filter(([key]) => INPUT_ARIA_ATTRS.has(key)));

const editableRoot = useTemplateRef('editableRoot');
const measureSpan = useTemplateRef('measureSpan');

// Internal editing value
const editingValue = ref(props.modelValue);

// Composition state for IME input
const composing = ref(false);

// Content for width calculation
const displayContent = computed(() => editingValue.value || props.placeholder);

// Sync when modelValue prop changes
watchEffect(() => {
	editingValue.value = props.modelValue;
});

// Resize logic
const { width: measuredWidth } = useElementSize(measureSpan);
const maxWidth = computed(() =>
	typeof props.maxWidth === 'number' ? `${props.maxWidth}px` : props.maxWidth,
);
const inputWidth = computed(() => {
	const measuredContentWidth = `${measuredWidth.value + 1}px`;

	if (typeof props.maxWidth === 'number') {
		return `${Math.max(props.minWidth, Math.min(measuredWidth.value + 1, props.maxWidth))}px`;
	}

	return `clamp(${props.minWidth}px, ${measuredContentWidth}, ${props.maxWidth})`;
});

const computedInlineStyles = computed(() => ({
	width: inputWidth.value,
	maxWidth: maxWidth.value,
	zIndex: 1,
}));
const computedContentStyles = {
	width: '100%',
	maxWidth: '100%',
	zIndex: 1,
};

function forceFocus() {
	const isReadOnly = attrs.readonly !== undefined ? attrs.readonly !== false : props.readOnly;
	if (editableRoot.value && !isReadOnly && !props.disabled) {
		editableRoot.value.edit();
	}
}

function forceCancel() {
	if (editableRoot.value) {
		editingValue.value = props.modelValue;
		editableRoot.value.cancel();
	}
}

function onSubmit() {
	const trimmed = editingValue.value.trim();
	if (!trimmed) {
		editingValue.value = props.modelValue;
		return;
	}
	if (trimmed !== props.modelValue) {
		emit('update:model-value', trimmed);
	}
}

function onInput(value: string) {
	editingValue.value = value;
}

function onStateChange(state: string) {
	if (state === 'cancel') {
		editingValue.value = props.modelValue;
	}
	// Prevent submit when composing (IME input)
	// When IME composition is ongoing, reka-ui triggers a submit state
	// We catch this and force the editable root back into edit mode to prevent focus loss
	if (state === 'submit' && composing.value) {
		composing.value = false;
		// Force the editable root back into edit mode to maintain focus
		editableRoot.value?.edit();
	}
}

defineExpose({ forceFocus, forceCancel });
</script>

<template>
	<EditableRoot
		ref="editableRoot"
		:placeholder="placeholder"
		:model-value="editingValue"
		submit-mode="both"
		:class="$style.inlineRenameRoot"
		:title="props.modelValue"
		:disabled="disabled"
		:max-length="maxLength"
		:readonly="readOnly"
		select-on-focus
		auto-resize
		v-bind="getRootAttrs()"
		@click="forceFocus"
		@submit="onSubmit"
		@update:model-value="onInput"
		@update:state="onStateChange"
	>
		<EditableArea
			:style="computedInlineStyles"
			:class="$style.inlineRenameArea"
			data-test-id="inline-editable-area"
		>
			<span ref="measureSpan" :class="$style.measureSpan">
				{{ displayContent }}
			</span>
			<EditablePreview
				data-test-id="inline-edit-preview"
				:class="$style.inlineRenamePreview"
				:style="computedContentStyles"
			/>
			<!-- Stop propagation for space key to prevent VueFlow from intercepting it -->
			<!-- when modifier keys (like Shift) are pressed. See: https://github.com/bcakmakoglu/vue-flow/issues/1999 -->
			<!-- size=1 stops the input's default intrinsic width from inflating fit-content sizing -->
			<EditableInput
				ref="input"
				v-bind="getInputAriaAttrs()"
				:size="1"
				data-test-id="inline-edit-input"
				:style="computedContentStyles"
				@input="onInput($event.target.value)"
				@keydown.space.stop
				@compositionstart="composing = true"
				@compositionend="composing = false"
			/>
		</EditableArea>
	</EditableRoot>
</template>

<style lang="scss" module>
@use '../../css/mixins/focus';
@use '../../css/mixins/input' as input-mixin;

.inlineRenameArea {
	@include input-mixin.theme-variables;

	cursor: pointer;
	width: fit-content;
	position: relative;
	/* With auto-resize, Reka sets `all: unset` inline on the input. The input can only inherit this value. */
	line-height: var(--n8n-inline-text-edit--line-height, var(--line-height--md));

	&::after {
		content: '';
		position: absolute;
		top: calc(var(--spacing--4xs) * -1);
		left: calc(var(--spacing--3xs) * -1);
		width: calc(100% + var(--spacing--xs));
		height: calc(100% + var(--spacing--2xs));
		border-radius: var(--radius);
		background-color: var(--input--color--background);
		box-shadow:
			var(--input--shadow),
			inset var(--input--border--shadow);
		opacity: 0;
		z-index: 0;
	}

	&:hover::after {
		box-shadow:
			var(--input--shadow--hover),
			inset var(--input--border--shadow--hover);
		opacity: 1;
	}

	&[data-focused] {
		cursor: text;

		&::after {
			@include focus.focus-ring;
			box-shadow:
				var(--input--shadow--focus),
				inset var(--input--border--shadow--focus);
			opacity: 1;
		}
	}

	&:has([aria-invalid='true']) {
		@include input-mixin.invalid-variables;
	}
}

.inlineRenameArea[data-readonly] {
	pointer-events: none;
	&::after {
		content: none;
	}
}

.inlineRenamePreview {
	display: block;
	width: fit-content;
	white-space: nowrap;
	text-overflow: ellipsis;
	overflow: hidden;
	position: relative;
}

.measureSpan {
	position: absolute;
	top: 0;
	visibility: hidden;
	white-space: pre;
	font-family: inherit;
	font-size: inherit;
	font-weight: inherit;
	letter-spacing: inherit;
}
</style>
