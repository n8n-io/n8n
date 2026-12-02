<script setup lang="ts">
import type { AppTemplateSummary } from '@n8n/api-types';
import { N8nCard, N8nIcon, N8nText } from '@n8n/design-system';

import { APP_TEMPLATE_CATEGORY_ICONS } from '../../apps.constants';
import { useAppTemplateLabels } from '../../composables/useAppTemplateLabels';

defineProps<{ template: AppTemplateSummary }>();

const emit = defineEmits<{ select: [] }>();

const { includesLabel } = useAppTemplateLabels();
</script>

<template>
	<!-- N8nCard has no keyboard support of its own, so the card is a button for the keyboard. -->
	<N8nCard
		hoverable
		role="button"
		tabindex="0"
		:class="$style.card"
		:data-test-id="`app-template-${template.id}`"
		@click="emit('select')"
		@keydown.enter.prevent="emit('select')"
		@keydown.space.prevent="emit('select')"
	>
		<template #header>
			<div :class="$style.title">
				<N8nIcon :icon="APP_TEMPLATE_CATEGORY_ICONS[template.category]" size="large" />
				<N8nText tag="h3" size="large" bold>{{ template.name }}</N8nText>
			</div>
		</template>
		<N8nText color="text-base" :class="$style.description">{{ template.description }}</N8nText>
		<template #footer>
			<N8nText size="small" color="text-light">{{ includesLabel(template) }}</N8nText>
		</template>
	</N8nCard>
</template>

<style lang="scss" module>
.card {
	height: 100%;
}

.title {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.description {
	display: -webkit-box;
	-webkit-box-orient: vertical;
	-webkit-line-clamp: 3;
	overflow: hidden;
}
</style>
