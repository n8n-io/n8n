<script setup lang="ts">
import { N8nCallout, N8nLink, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { BROWSER_NODE_TYPE } from 'n8n-workflow';
import { computed } from 'vue';

import { useInstanceAiEditorCapability } from '@/app/composables/useInstanceAiEditorCapability';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { injectNDVStore } from '@/features/ndv/shared/ndv.store';

const i18n = useI18n();
const { recordBrowserSteps } = useInstanceAiEditorCapability();
const ndvStore = injectNDVStore();
const workflowDocumentStore = injectWorkflowDocumentStore();

// Recording is for an empty session. Once steps follow this node, the callout is noise.
const hasBrowserSteps = computed(() => {
	const nodeName = ndvStore.value.activeNode?.name;
	const store = workflowDocumentStore?.value;
	if (!nodeName || !store) return false;
	return store
		.getChildNodes(nodeName)
		.some((child) => store.getNodeByName(child)?.type === BROWSER_NODE_TYPE);
});
</script>

<template>
	<N8nCallout
		v-if="recordBrowserSteps && !hasBrowserSteps"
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
