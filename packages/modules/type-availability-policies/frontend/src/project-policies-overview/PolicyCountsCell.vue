<script setup lang="ts">
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const { allowed, restricted } = defineProps<{ allowed: number; restricted: number }>();

const i18n = useI18n();
</script>

<template>
	<!-- The icons and numbers are for the eye. The label is what a screen reader reads. -->
	<span
		role="img"
		:class="$style.counts"
		:aria-label="
			i18n.baseText('typeAvailabilityPolicies.projectsOverview.table.counts', {
				interpolate: { allowed, restricted },
			})
		"
	>
		<N8nIcon icon="check" size="small" color="text-dark" />
		<N8nText color="text-dark">{{ allowed }}</N8nText>
		<span :class="$style.dot">·</span>
		<N8nIcon icon="lock" size="small" color="text-dark" />
		<N8nText color="text-dark">{{ restricted }}</N8nText>
	</span>
</template>

<style lang="scss" module>
.counts {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
}

.dot {
	margin-inline: var(--spacing--4xs);
	color: var(--color--text--tint-1);
}
</style>
