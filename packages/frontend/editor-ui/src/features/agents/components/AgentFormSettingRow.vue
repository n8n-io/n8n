<script setup lang="ts">
import { computed } from 'vue';
import { N8nFormField, type FormFieldSlotProps } from '@n8n/design-system';

const props = withDefaults(
	defineProps<{
		layout?: 'horizontal' | 'vertical';
		actionMaxWidth?: string;
		title: string;
		description?: string;
	}>(),
	{
		layout: 'horizontal',
	},
);

defineSlots<{
	default?: (props: FormFieldSlotProps) => unknown;
}>();

const fieldStyle = computed(() =>
	props.actionMaxWidth && props.layout !== 'vertical'
		? { gridTemplateColumns: `minmax(0, 1fr) fit-content(${props.actionMaxWidth})` }
		: undefined,
);
</script>

<template>
	<N8nFormField
		:class="{ [$style.singleLine]: layout !== 'vertical' && !description }"
		:style="fieldStyle"
		:label="title"
		:hint="description"
		:orientation="layout"
		:data-layout="layout"
	>
		<template #default="{ controlProps }">
			<div :class="$style.control">
				<slot :control-props="controlProps" />
			</div>
		</template>
	</N8nFormField>
</template>

<style lang="scss" module>
.singleLine.singleLine {
	align-items: center;
}

.control {
	display: flex;
	align-items: center;
	min-width: 0;
}
</style>
