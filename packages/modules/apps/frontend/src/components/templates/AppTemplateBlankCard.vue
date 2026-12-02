<script setup lang="ts">
import { N8nCard, N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const emit = defineEmits<{ select: [] }>();

const i18n = useI18n();
</script>

<template>
	<!-- N8nCard has no keyboard support of its own, so the card is a button for the keyboard. -->
	<N8nCard
		hoverable
		role="button"
		tabindex="0"
		:class="$style.card"
		data-test-id="app-template-blank"
		@click="emit('select')"
		@keydown.enter.prevent="emit('select')"
		@keydown.space.prevent="emit('select')"
	>
		<template #header>
			<div :class="$style.title">
				<N8nIcon icon="wand-sparkles" size="large" />
				<N8nText tag="h3" size="large" bold>
					{{ i18n.baseText('apps.templates.blank.title') }}
				</N8nText>
			</div>
		</template>
		<N8nText color="text-base" :class="$style.description">
			{{ i18n.baseText('apps.templates.blank.description') }}
		</N8nText>
		<template #footer>
			<N8nText size="small" color="text-light">
				{{ i18n.baseText('apps.templates.blank.action') }}
			</N8nText>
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
