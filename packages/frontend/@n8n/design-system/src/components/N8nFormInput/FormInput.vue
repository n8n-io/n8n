<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';

import { getValidationError, VALIDATORS } from './validators';
import { t } from '../../locale';
import type {
	Rule,
	RuleGroup,
	IValidator,
	Validatable,
	InputModelValuePropType,
	InputTypePropType,
	SwitchModelValuePropType,
	CheckboxModelValuePropType,
	InputAutocompletePropType,
} from '../../types';
import N8nCheckbox from '../../v2/components/Checkbox/Checkbox.vue';
import type { SelectValue } from '../../v2/components/Select/Select.types';
import N8nSelect2 from '../../v2/components/Select/Select.vue';
import N8nInput from '../N8nInput';
import N8nInputLabel from '../N8nInputLabel';
import N8nLink from '../N8nLink';
import N8nSwitch from '../N8nSwitch';

export interface Props {
	modelValue: Validatable;
	label: string;
	infoText?: string;
	required?: boolean;
	showRequiredAsterisk?: boolean;
	type?: string;
	placeholder?: string;
	tooltipText?: string;
	showValidationWarnings?: boolean;
	validateOnBlur?: boolean;
	documentationUrl?: string;
	documentationText?: string;
	validationRules?: Array<Rule | RuleGroup>;
	validators?: { [key: string]: IValidator | RuleGroup };
	maxlength?: number;
	options?: Array<{ value: string | number; label: string; disabled?: boolean }>;
	autocomplete?: InputAutocompletePropType;
	name?: string;
	/** Id of the control. An external label uses this with `for`. */
	id?: string;
	focusInitially?: boolean;
	labelSize?: 'small' | 'medium' | 'large';
	disabled?: boolean;
	activeLabel?: string;
	inactiveLabel?: string;
	teleported?: boolean;
	tagSize?: 'small' | 'medium' | 'large';
	autosize?: boolean | { minRows: number; maxRows: number };
}

const props = withDefaults(defineProps<Props>(), {
	documentationText: 'Open docs',
	labelSize: 'medium',
	type: 'text',
	showRequiredAsterisk: true,
	validateOnBlur: true,
	teleported: true,
	tagSize: 'large',
	autosize: false,
});

const emit = defineEmits<{
	validate: [shouldValidate: boolean];
	'update:modelValue': [value: Validatable];
	focus: [];
	blur: [];
	enter: [];
}>();

const state = reactive({
	hasBlurred: false,
	isTyping: false,
});

const inputRef = ref<HTMLTextAreaElement | null>(null);
const fieldRef = ref<HTMLElement | null>(null);
let selectBlurTimer: ReturnType<typeof setTimeout> | undefined;

const controlId = computed(() => props.id || props.name);

function selectTrigger(): HTMLElement | undefined {
	const trigger = fieldRef.value?.querySelector('[role="combobox"]');
	return trigger instanceof HTMLElement ? trigger : undefined;
}

function selectMenu(): HTMLElement | undefined {
	const controls = selectTrigger()?.getAttribute('aria-controls');
	if (!controls) return undefined;
	const menu = document.getElementById(controls);
	return menu instanceof HTMLElement ? menu : undefined;
}

function nodeIn(target: EventTarget | null, root: HTMLElement | undefined): boolean {
	return Boolean(root && target instanceof Node && (root === target || root.contains(target)));
}

function isSelectMenuTarget(target: EventTarget | null): boolean {
	return nodeIn(target, selectMenu());
}

function isSelectFieldTarget(target: EventTarget | null): boolean {
	return nodeIn(target, selectTrigger());
}

function isInThisSelect(target: EventTarget | null): boolean {
	return isSelectFieldTarget(target) || isSelectMenuTarget(target);
}

function getInputValidationError(): ReturnType<IValidator['validate']> {
	const rules = props.validationRules || [];
	const validators = {
		...VALIDATORS,
		...(props.validators || {}),
	} as { [key: string]: IValidator | RuleGroup };

	if (props.required) {
		const error = getValidationError(
			props.modelValue,
			validators,
			validators.REQUIRED as IValidator,
		);
		if (error) return error;
	}

	for (let i = 0; i < rules.length; i++) {
		if (rules[i].hasOwnProperty('name')) {
			const rule = rules[i] as Rule;
			if (validators[rule.name]) {
				const error = getValidationError(
					props.modelValue,
					validators,
					validators[rule.name] as IValidator,
					rule.config,
				);
				if (error) return error;
			}
		}

		if (rules[i].hasOwnProperty('rules')) {
			const rule = rules[i] as RuleGroup;
			const error = getValidationError(props.modelValue, validators, rule);
			if (error) return error;
		}
	}

	return null;
}

function onBlur() {
	state.hasBlurred = true;
	state.isTyping = false;
	emit('blur');
}

function onUpdateModelValue(value: Validatable) {
	state.isTyping = true;
	emit('update:modelValue', value);
}

function isSelectValue(value: unknown): value is SelectValue {
	return typeof value === 'string' || typeof value === 'number';
}

const selectItems = computed(() =>
	(props.options ?? []).flatMap((option) => {
		if (option.value === '' || !option.label) return [];
		return [
			{
				value: option.value,
				label: option.label,
				disabled: option.disabled,
			},
		];
	}),
);

const selectModel = computed(() => {
	const value: unknown = props.modelValue;
	if (props.type === 'multi-select') {
		return Array.isArray(value) ? value.filter(isSelectValue) : [];
	}
	return isSelectValue(value) ? value : undefined;
});

function onSelectValue(value: SelectValue | SelectValue[] | undefined) {
	if (Array.isArray(value)) {
		// Multi-select stores a list. The form value type does not include arrays.
		state.isTyping = true;
		emit('update:modelValue', value as unknown as Validatable);
		return;
	}
	onUpdateModelValue(value ?? '');
}

function onFocus() {
	emit('focus');
}

function onFieldKeydown(event: KeyboardEvent) {
	// Escape must reach the dismissable layer, which closes the menu and leaves the dialog open.
	// Enter has already chosen the option. Stop it so the form does not submit.
	if (isSelectMenuTarget(event.target)) {
		if (event.key === 'Enter') event.stopPropagation();
		return;
	}
	event.stopPropagation();
}

function onEnter(event: KeyboardEvent) {
	if (event.isComposing || event.keyCode === 229) return;
	// Enter opens the menu or picks an option. It does not submit the form.
	if (isSelectFieldTarget(event.target) || isSelectMenuTarget(event.target)) return;
	event.preventDefault();
	emit('enter');
}

function scheduleSelectBlur() {
	if (selectBlurTimer !== undefined) clearTimeout(selectBlurTimer);
	selectBlurTimer = setTimeout(() => {
		selectBlurTimer = undefined;
		if (isInThisSelect(document.activeElement)) return;
		onBlur();
	}, 0);
}

function onSelectBlur(event: FocusEvent) {
	// Opening the menu moves focus into it. That is not a field blur.
	if (isInThisSelect(event.relatedTarget)) return;
	scheduleSelectBlur();
}

function onSelectOpen(open: boolean) {
	if (open) return;
	scheduleSelectBlur();
}

const validationError = computed<{ message: string } | null>(() => {
	const error = getInputValidationError();

	if (error) {
		if ('messageKey' in error) {
			return {
				message: t(error.messageKey, error.options),
			};
		} else {
			return {
				message: error.message,
			};
		}
	}

	return null;
});

const showErrors = computed(
	() =>
		!!validationError.value &&
		((props.validateOnBlur && state.hasBlurred && !state.isTyping) || props.showValidationWarnings),
);

onMounted(() => {
	emit('validate', !validationError.value);

	if (props.focusInitially && inputRef.value) inputRef.value.focus();
});

onBeforeUnmount(() => {
	if (selectBlurTimer !== undefined) clearTimeout(selectBlurTimer);
});

watch(validationError, (error) => emit('validate', !error));

defineExpose({ inputRef });
</script>

<template>
	<N8nCheckbox
		v-if="type === 'checkbox'"
		ref="inputRef"
		:label="label"
		:disabled="disabled"
		:model-value="modelValue as CheckboxModelValuePropType"
		@update:model-value="onUpdateModelValue"
		@focus="onFocus"
	/>
	<N8nInputLabel
		v-else-if="type === 'toggle'"
		:input-name="controlId"
		:label="label"
		:tooltip-text="tooltipText"
		:required="required && showRequiredAsterisk"
		:size="labelSize"
	>
		<template #content>
			{{ tooltipText }}
		</template>
		<N8nSwitch
			:id="controlId"
			size="large"
			:aria-label="label"
			:disabled="disabled"
			:model-value="modelValue as SwitchModelValuePropType"
			@update:model-value="onUpdateModelValue"
		/>
	</N8nInputLabel>
	<N8nInputLabel
		v-else
		:input-name="controlId"
		:label="label"
		:tooltip-text="tooltipText"
		:required="required && showRequiredAsterisk"
		:size="labelSize"
	>
		<div
			ref="fieldRef"
			:class="showErrors ? $style.errorInput : ''"
			@keydown="onFieldKeydown"
			@keydown.enter.exact="onEnter"
		>
			<slot v-if="$slots.default" />
			<N8nSelect2
				v-else-if="type === 'select' || type === 'multi-select'"
				:id="controlId"
				ref="inputRef"
				:model-value="selectModel"
				:items="selectItems"
				:placeholder="placeholder"
				:aria-label="label || undefined"
				:multiple="type === 'multi-select'"
				:disabled="disabled"
				:name="name"
				:teleported="teleported"
				:size="tagSize"
				@update:model-value="onSelectValue"
				@update:open="onSelectOpen"
				@focus="onFocus"
				@blur="onSelectBlur"
			/>
			<N8nInput
				v-else
				:id="controlId"
				ref="inputRef"
				:name="name"
				:type="type as InputTypePropType"
				:placeholder="placeholder"
				:model-value="modelValue as InputModelValuePropType"
				:maxlength="maxlength"
				:autocomplete="autocomplete"
				:disabled="disabled"
				:size="tagSize"
				:autosize
				@update:model-value="onUpdateModelValue"
				@blur="onBlur"
				@focus="onFocus"
			/>
		</div>
		<div v-if="showErrors" :class="$style.errors">
			<span v-text="validationError?.message" />
			<N8nLink
				v-if="documentationUrl && documentationText"
				:to="documentationUrl"
				:new-window="true"
				size="small"
				theme="danger"
			>
				{{ documentationText }}
			</N8nLink>
		</div>
		<div v-else-if="infoText" :class="$style.infoText">
			<span size="small" v-text="infoText" />
		</div>
	</N8nInputLabel>
</template>

<style lang="scss" module>
.infoText {
	margin-top: var(--spacing--2xs);
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--regular);
	color: var(--color--text);
}

.errors {
	composes: infoText;
	color: var(--color--danger);
}

.errorInput {
	--input--border-color: var(--color--danger);
}
</style>
