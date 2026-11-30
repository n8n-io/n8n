<script setup lang="ts">
// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import { N8nButton } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { ref } from 'vue';

import { useUnpublishedWorkflowsReminderHandoff } from '@/experiments/unpublishedWorkflowsReminder/composables/useUnpublishedWorkflowsReminderHandoff';
import { UNPUBLISHED_WORKFLOWS_REMINDER_CTA_KEYS } from '@/experiments/unpublishedWorkflowsReminder/unpublishedWorkflowsReminder.utils';
import type { UnpublishedWorkflowsReminderShownWorkflow } from '@/experiments/unpublishedWorkflowsReminder/stores/unpublishedWorkflowsReminder.store';

const props = defineProps<{
	workflow: UnpublishedWorkflowsReminderShownWorkflow;
}>();

const i18n = useI18n();
const { continueWorkflow } = useUnpublishedWorkflowsReminderHandoff();
const starting = ref(false);

async function onClick() {
	if (starting.value) return;
	starting.value = true;
	try {
		await continueWorkflow(props.workflow, 'workflows_list');
	} finally {
		starting.value = false;
	}
}
</script>

<template>
	<N8nButton
		variant="outline"
		size="xsmall"
		:loading="starting"
		:icon="workflow.status === 'ready' ? undefined : 'n8n-assistant'"
		data-test-id="workflow-card-unpublished-workflows-reminder"
		data-attr="workflow-card-unpublished-workflows-reminder"
		@click="onClick"
	>
		{{ i18n.baseText(UNPUBLISHED_WORKFLOWS_REMINDER_CTA_KEYS[workflow.status]) }}
	</N8nButton>
</template>
