<script setup lang="ts">
import { N8nCallout, N8nLink, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';

import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';

const i18n = useI18n();
const { recordBrowserSteps } = useInstanceAiEditorCapability();
</script>

<template>
	<N8nCallout
		v-if="recordBrowserSteps"
		theme="secondary"
		data-test-id="browser-record-steps-callout"
	>
		<N8nText size="small">{{ i18n.baseText('browserScript.record.description') }}</N8nText>
		{{ ' ' }}
		<N8nLink
			theme="secondary"
			size="small"
			:bold="true"
			:underline="true"
			data-test-id="browser-record-steps"
			@click="recordBrowserSteps"
		>
			{{ i18n.baseText('browserScript.record.action') }}
		</N8nLink>
	</N8nCallout>
</template>
