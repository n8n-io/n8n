<script setup lang="ts">
import { N8nIcon, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineProps<{ official?: boolean }>();
const i18n = useI18n();
</script>

<template>
	<N8nText :class="$style.label" color="text-light" size="small" bold>
		<N8nIcon v-if="!official" :class="$style.icon" icon="box" />
		<slot>{{ i18n.baseText('communityNodeDetails.installed') }}</slot>
	</N8nText>
</template>

<style lang="scss" module>
.label {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--3xs);
}
.icon {
	flex-shrink: 0;
	color: var(--color--text);
}
</style>
