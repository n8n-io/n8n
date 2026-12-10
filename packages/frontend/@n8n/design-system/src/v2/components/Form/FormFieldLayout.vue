<!--
	Internal part. Only N8nFormField and N8nFormFieldGroup use it. Do not export it.
	The two components share the label row, hint, error, and spacing, so the markup is in one place.
-->
<script setup lang="ts">
import { computed } from 'vue';

import type { FormFieldBaseProps, FormFieldBaseSlots, FormFieldOrientation } from './Form.types';
import N8nText from '../../../components/N8nText';
import N8nVisuallyHidden from '../../../components/N8nVisuallyHidden';

/** Props for the internal layout that `N8nFormField` and `N8nFormFieldGroup` share. */
interface FormFieldLayoutProps extends FormFieldBaseProps {
	/** Element for the label. `label` connects to the control with `for`. `span` names a group. */
	labelTag: 'label' | 'span';
	/** Id of the label text. */
	labelId: string;
	/** Id of the control that the label points to. Only for `labelTag="label"`. */
	labelFor?: string;
	/** Id of the hint text. */
	hintId: string;
	/** Id of the error text. */
	errorId: string;
	/** Layout of the field. */
	orientation?: FormFieldOrientation;
}

interface FormFieldLayoutSlots extends FormFieldBaseSlots {
	/** The control. */
	default?: () => unknown;
}

const props = withDefaults(defineProps<FormFieldLayoutProps>(), {
	required: false,
	hint: undefined,
	error: undefined,
	labelFor: undefined,
	labelVisibility: 'visible',
	orientation: 'vertical',
});
const slots = defineSlots<FormFieldLayoutSlots>();

const hasError = computed(() => !!props.error);
const hasHint = () => !hasError.value && (!!props.hint || !!slots.hint);
const hasMessage = () => hasError.value || hasHint();
const hasLabelRow = () =>
	props.labelVisibility === 'visible' || !!slots['label-leading'] || !!slots['label-trailing'];
</script>

<template>
	<div
		:class="[
			$style.field,
			orientation === 'horizontal' ? $style.horizontal : $style.vertical,
			!hasMessage() && $style.noMessage,
			!hasLabelRow() && $style.noLabel,
		]"
		:data-invalid="hasError ? '' : undefined"
	>
		<div :class="[$style.labelRow, !hasLabelRow() && $style.labelRowHidden]">
			<span v-if="$slots['label-leading']" :class="$style.labelLeading">
				<slot name="label-leading" />
			</span>
			<component
				:is="labelVisibility === 'visually-hidden' ? N8nVisuallyHidden : 'span'"
				:class="labelVisibility === 'visible' ? $style.labelContent : undefined"
			>
				<component :is="labelTag" :id="labelId" :for="labelFor" :class="$style.label">
					<N8nText bold step="sm">{{ label }}</N8nText>
				</component>
				<N8nText v-if="required" aria-hidden="true" step="sm" color="danger">*</N8nText>
			</component>
			<span v-if="$slots['label-trailing']" :class="$style.labelTrailing">
				<slot name="label-trailing" />
			</span>
		</div>
		<div :class="$style.control">
			<slot />
		</div>
		<div :class="[$style.message, !hasMessage() && $style.messageEmpty]">
			<N8nText v-if="hasHint()" :id="hintId" step="xs" color="text-light">
				<slot name="hint">{{ hint }}</slot>
			</N8nText>
			<N8nText v-if="hasError" :id="errorId" step="xs" color="danger">
				<slot name="error">{{ error }}</slot>
			</N8nText>
		</div>
	</div>
</template>

<style lang="scss" module>
@use '../../../css/mixins/utils';

.field {
	--form-field--gap: var(--n8n-form-field--gap, var(--spacing--3xs));
	--form-field--column-gap: var(--n8n-form-field--column-gap, var(--spacing--md));

	position: relative;
	display: grid;
	row-gap: var(--form-field--gap);
	min-width: 0;
}

.vertical {
	grid-template-columns: minmax(0, 1fr);
	grid-template-areas:
		'label'
		'control'
		'message';
}

.horizontal {
	grid-template-columns: minmax(0, 1fr) auto;
	grid-template-rows: auto auto;
	grid-template-areas:
		'label control'
		'message control';
	column-gap: var(--form-field--column-gap);
	align-items: start;

	.control {
		align-self: center;
	}
}

.labelRow {
	grid-area: label;
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	min-width: 0;
}

.labelRowHidden {
	@include utils.utils-sr-only;
	grid-area: auto;
}

.labelContent {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.label {
	display: inline-flex;
	color: var(--text-color);
}

.labelLeading {
	display: inline-flex;
	align-items: center;
}

.labelTrailing {
	display: inline-flex;
	align-items: center;
	margin-inline-start: auto;
	padding-inline-start: var(--spacing--xs);
}

.control {
	grid-area: control;
	min-width: 0;
}

.message {
	grid-area: message;
	font-size: var(--font-size--xs);
}

.messageEmpty {
	position: absolute;
}

.vertical.noMessage {
	grid-template-areas:
		'label'
		'control';
}

.horizontal.noMessage {
	grid-template-rows: auto;
	grid-template-areas: 'label control';
}

.noLabel {
	grid-template-columns: minmax(0, 1fr);
	grid-template-rows: auto;
	grid-template-areas:
		'control'
		'message';

	&.noMessage {
		grid-template-areas: 'control';
	}
}
</style>
