<script setup lang="ts">
import { N8nAiActivityStep, N8nIcon } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

defineOptions({ inheritAttrs: false });
defineProps<{ event: { payload: string } }>();

const i18n = useI18n();
</script>

<template>
	<N8nAiActivityStep
		role="status"
		:label="i18n.baseText('agents.chat.skillUpdated', { interpolate: { name: event.payload } })"
		:title="event.payload"
		:has-content="false"
	>
		<template #prefix>
			<N8nIcon icon="refresh-cw" size="small" aria-hidden="true" />
		</template>
	</N8nAiActivityStep>
</template>
