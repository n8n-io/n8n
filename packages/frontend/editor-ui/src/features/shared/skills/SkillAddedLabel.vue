<script setup lang="ts">
import { computed } from 'vue';
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

const props = defineProps<{ scopes?: Array<{ label: string }> }>();
const i18n = useI18n();
const addedTo = computed(() => {
	const scope = new Intl.ListFormat(i18n.locale, { type: 'unit', style: 'short' }).format(
		props.scopes?.map(({ label }) => label) ?? [],
	);
	return i18n.baseText('settings.context.skills.catalog.addedTo', { interpolate: { scope } });
});
</script>

<template>
	<N8nText
		v-if="scopes?.length || $slots.default"
		:class="$style.label"
		color="success"
		size="small"
	>
		<N8nIcon icon="check" size="small" aria-hidden="true" />
		<span
			><slot>{{ addedTo }}</slot></span
		>
	</N8nText>
</template>

<style lang="scss" module>
.label {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--4xs);
	overflow-wrap: anywhere;
}
</style>
