<script setup lang="ts">
import { useId } from 'vue';

import type { FormSectionProps, FormSectionSlots } from './Form.types';
import N8nText from '../../../components/N8nText';
import N8nVisuallyHidden from '../../../components/N8nVisuallyHidden';

defineOptions({ name: 'N8nFormSection' });

withDefaults(defineProps<FormSectionProps>(), {
	description: undefined,
	headerVisibility: 'visible',
	layout: 'stacked',
});
defineSlots<FormSectionSlots>();

const titleId = useId();
const descriptionId = useId();
</script>

<template>
	<section
		role="group"
		data-form-section
		:class="$style.section"
		:aria-labelledby="titleId"
		:aria-describedby="description ? descriptionId : undefined"
	>
		<component
			:is="headerVisibility === 'visually-hidden' ? N8nVisuallyHidden : 'div'"
			:as-child="headerVisibility === 'visually-hidden' ? true : undefined"
		>
			<div :class="$style.header">
				<N8nText :id="titleId" tag="h3" bold step="md" :class="$style.title">{{ title }}</N8nText>
				<N8nText v-if="description" :id="descriptionId" tag="p" step="sm" color="text-light">
					{{ description }}
				</N8nText>
			</div>
		</component>
		<div :class="[$style.content, layout === 'column' ? $style.column : $style.stacked]">
			<slot />
		</div>
	</section>
</template>

<style lang="css" module>
.section {
	--form-section--gap: var(--n8n-form-section--gap, var(--spacing--md));
	--form-section--field-gap: var(--n8n-form-section--field-gap, var(--spacing--md));
	--form-section--padding-block: var(--n8n-form-section--padding-block, var(--spacing--md));
	--form-section--padding-inline: var(--n8n-form-section--padding-inline, 0);

	display: flex;
	flex-direction: column;
	gap: var(--form-section--gap);
	container-type: inline-size;
	padding-block: var(--form-section--padding-block);
	padding-inline: var(--form-section--padding-inline);
}

.header {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--4xs);
}

.content {
	display: grid;
	grid-template-columns: minmax(0, 1fr);
	gap: var(--form-section--field-gap);
}

@container (min-width: 480px) {
	.column {
		grid-template-columns: var(--n8n-form-section--column-split, repeat(2, minmax(0, 1fr)));
		gap: var(--n8n-form-section--column-gap, 0);
	}
}
</style>
