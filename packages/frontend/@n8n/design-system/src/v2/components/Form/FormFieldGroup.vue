<script setup lang="ts">
import { computed, useId } from 'vue';

import type {
	FormFieldGroupControlProps,
	FormFieldGroupProps,
	FormFieldGroupSlots,
} from './Form.types';
import FormFieldLayout from './FormFieldLayout.vue';

defineOptions({ name: 'N8nFormFieldGroup' });

const props = withDefaults(defineProps<FormFieldGroupProps>(), {
	required: false,
	hint: undefined,
	error: undefined,
	labelVisibility: 'visible',
});
const slots = defineSlots<FormFieldGroupSlots>();

const labelId = useId();
const hintId = useId();
const errorId = useId();

const describedBy = computed(() => {
	if (props.error) return errorId;
	return props.hint || slots.hint ? hintId : undefined;
});

const controlProps = computed<FormFieldGroupControlProps>(() => ({
	...(props.error ? { 'aria-invalid': true } : {}),
	...(props.required ? { 'aria-required': true } : {}),
}));
</script>

<template>
	<FormFieldLayout
		role="group"
		:aria-labelledby="labelId"
		:aria-describedby="describedBy"
		label-tag="span"
		:label="label"
		:label-id="labelId"
		:hint-id="hintId"
		:error-id="errorId"
		:required="required"
		:hint="hint"
		:error="error"
		:label-visibility="labelVisibility"
	>
		<template v-if="slots['label-leading']" #label-leading><slot name="label-leading" /></template>
		<template v-if="slots['label-trailing']" #label-trailing
			><slot name="label-trailing"
		/></template>
		<template v-if="slots.hint" #hint><slot name="hint" /></template>
		<template v-if="slots.error" #error><slot name="error" /></template>
		<slot :control-props="controlProps" />
	</FormFieldLayout>
</template>
