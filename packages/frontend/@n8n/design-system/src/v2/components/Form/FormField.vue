<script setup lang="ts">
import { computed, useId } from 'vue';

import type { FormFieldControlProps, FormFieldProps, FormFieldSlots } from './Form.types';
import FormFieldLayout from './FormFieldLayout.vue';

defineOptions({ name: 'N8nFormField' });

const props = withDefaults(defineProps<FormFieldProps>(), {
	required: false,
	hint: undefined,
	error: undefined,
	orientation: 'vertical',
	labelVisibility: 'visible',
});
const slots = defineSlots<FormFieldSlots>();

const controlId = useId();
const labelId = useId();
const hintId = useId();
const errorId = useId();

const controlProps = computed<FormFieldControlProps>(() => {
	const hasHint = !!props.hint || !!slots.hint;
	const describedBy = props.error ? errorId : hasHint ? hintId : undefined;
	return {
		id: controlId,
		'aria-labelledby': labelId,
		...(props.error ? { 'aria-invalid': true } : {}),
		...(describedBy ? { 'aria-describedby': describedBy } : {}),
		...(props.required ? { 'aria-required': true } : {}),
	};
});
</script>

<template>
	<FormFieldLayout
		label-tag="label"
		:label="label"
		:label-id="labelId"
		:label-for="controlId"
		:hint-id="hintId"
		:error-id="errorId"
		:required="required"
		:hint="hint"
		:error="error"
		:orientation="orientation"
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
