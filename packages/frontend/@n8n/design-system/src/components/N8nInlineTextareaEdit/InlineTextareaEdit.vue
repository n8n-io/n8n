<script setup lang="ts">
import { EditableArea, EditableInput, EditablePreview, EditableRoot } from 'reka-ui';
import { nextTick, ref, useId, useTemplateRef, watch } from 'vue';

import N8nText from '../N8nText';

/**
 * A text of several lines, edited in place. Enter or a click outside saves,
 * Shift+Enter adds a line break, and Esc cancels. The component emits
 * `update:model-value` once for each saved edit, and never for an empty or unchanged text.
 * `hint`, and a counter when `maxLength` is set, show under the text box while the user edits. `label` names the text box for screen readers.
 * `previewLines` cuts the shown text to that number of lines. The edit always shows all of it.
 */
const props = defineProps<{
	modelValue: string;
	placeholder: string;
	label: string;
	maxLength?: number;
	disabled?: boolean;
	hint?: string;
	previewLines?: number;
}>();

const emit = defineEmits<{
	'update:model-value': [value: string];
}>();

const editableRoot = useTemplateRef('editableRoot');
const editableInput = useTemplateRef('editableInput');
const hintId = useId();

const draft = ref(props.modelValue);
// reka updates `draft` only on submit, so the counter reads the text box on each input.
const typedLength = ref(props.modelValue.length);

watch(
	() => props.modelValue,
	(value) => {
		draft.value = value;
	},
);

// reka starts an edit on focus also while disabled, so end it at once.
function onStateChange(state: string) {
	if (state === 'edit' && props.disabled) {
		editableRoot.value?.cancel();
		return;
	}

	if (state === 'edit') {
		typedLength.value = draft.value.length;
		void nextTick(placeCaretAtEnd);
	}

	if (state === 'cancel') {
		draft.value = props.modelValue;
	}
}

// Make sure a click to edit puts the caret after the text, so one key does not replace all of it.
function placeCaretAtEnd() {
	const textarea = editableInput.value?.$el as HTMLTextAreaElement | undefined;
	textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
}

function onSubmit() {
	const trimmed = draft.value.trim();
	if (!trimmed || trimmed === props.modelValue) {
		draft.value = props.modelValue;
		return;
	}

	emit('update:model-value', trimmed);
}

// Some browsers send this key code, without `isComposing`, while an IME keyboard composes a word.
const IME_COMPOSITION_KEYCODE = 229;

// Make sure the Enter that saves does not add a line break to the text.
function onKeydownCapture(event: KeyboardEvent) {
	if (event.key !== 'Enter' && event.key !== 'Escape') {
		return;
	}

	/**
	 * Make sure the Enter or Esc that confirms or drops a word of an IME keyboard
	 * does not save or cancel. For the IME Composing event, there is no `event.code`
	 * available yet, so we need to keep the deprecated keyCode check for now.
	 */
	const isImeComposing = event.isComposing || event.keyCode === IME_COMPOSITION_KEYCODE;
	if (isImeComposing) {
		event.stopPropagation();
		return;
	}

	if (event.key === 'Enter' && !event.shiftKey && !event.metaKey) {
		event.preventDefault();
	}
}

function onInput(event: Event) {
	typedLength.value = (event.target as HTMLTextAreaElement).value.length;
}

function forceFocus() {
	if (!props.disabled) {
		editableRoot.value?.edit();
	}
}

function forceCancel() {
	editableRoot.value?.cancel();
}

defineExpose({ forceFocus, forceCancel });
</script>

<template>
	<EditableRoot
		ref="editableRoot"
		v-slot="{ isEditing }"
		v-model="draft"
		:placeholder="placeholder"
		:max-length="maxLength"
		:disabled="disabled"
		submit-mode="both"
		:class="$style.root"
		@submit="onSubmit"
		@update:state="onStateChange"
	>
		<EditableArea :class="$style.area" @keydown.capture="onKeydownCapture">
			<EditablePreview
				:class="[$style.preview, { [$style.clamped]: previewLines }]"
				:style="previewLines ? { '--preview-lines': previewLines } : undefined"
				:title="previewLines && draft ? draft : undefined"
				data-test-id="inline-textarea-edit-preview"
			>
				<template v-if="draft">{{ draft }}</template>
				<span v-else :class="$style.placeholder">{{ placeholder }}</span>
			</EditablePreview>
			<EditableInput
				ref="editableInput"
				as="textarea"
				rows="3"
				:aria-label="label"
				:aria-describedby="hint ? hintId : undefined"
				:class="$style.input"
				data-test-id="inline-textarea-edit-input"
				@input="onInput"
			/>
		</EditableArea>
		<!-- The same hint and counter row as the collection dialog had. -->
		<div v-if="hint || maxLength" v-show="isEditing" :class="$style.footer">
			<N8nText
				v-if="hint"
				:id="hintId"
				step="2xs"
				color="text-light"
				data-test-id="inline-textarea-edit-hint"
			>
				{{ hint }}
			</N8nText>
			<N8nText
				v-if="maxLength"
				:class="$style.counter"
				step="2xs"
				color="text-light"
				data-test-id="inline-textarea-edit-counter"
			>
				{{ typedLength }} / {{ maxLength }}
			</N8nText>
		</div>
	</EditableRoot>
</template>

<style lang="scss" module>
@use '../../css/mixins/focus';

.root {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

// The same hover and focus box as N8nInlineTextEdit.
.area {
	position: relative;
	cursor: pointer;

	&::after {
		content: '';
		position: absolute;
		top: calc(var(--spacing--4xs) * -1);
		left: calc(var(--spacing--3xs) * -1);
		width: calc(100% + var(--spacing--xs));
		height: calc(100% + var(--spacing--2xs));
		border-radius: var(--radius);
		box-shadow: inset 0 0 0 var(--border-width) var(--color--foreground);
		opacity: 0;
		pointer-events: none;
	}

	&:hover::after {
		opacity: 1;
	}

	&[data-focused] {
		cursor: text;

		&::after {
			@include focus.focus-ring;
			opacity: 1;
		}
	}

	&[data-disabled] {
		cursor: default;
	}
}

// reka shows one part at a time with the `hidden` attribute, so `display` must not override it.
// Keep the line breaks and spaces of a saved text.
.preview:not([hidden]) {
	display: block;
	white-space: pre-wrap;
}

// Cut a long text to `previewLines` lines. The title shows all of it on hover.
.clamped:not([hidden]) {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: var(--preview-lines);
	line-clamp: var(--preview-lines);
	overflow: hidden;
}

.footer {
	display: flex;
	gap: var(--spacing--xs);
}

.counter {
	margin-inline-start: auto;
	white-space: nowrap;
	font-variant-numeric: tabular-nums;
}

.placeholder {
	color: var(--color--text--tint-2);
}

// The text box opens with 3 lines and grows with its text.
.input:not([hidden]) {
	display: block;
	width: 100%;
	field-sizing: content;
	min-height: 3lh;
	padding: 0;
	border: none;
	outline: none;
	resize: none;
	background: transparent;
	color: inherit;
	font: inherit;
	line-height: inherit;

	// The box grows with its text, so it never needs a scrollbar.
	@supports (field-sizing: content) {
		overflow: hidden;
	}

	// Without `field-sizing`, the box does not grow, so the user can enlarge it.
	@supports not (field-sizing: content) {
		resize: vertical;
	}
}
</style>
