<!-- Injects the "Fix with n8n Assistant" button inside a workflow error toast. -->
<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';
import { useWorkflowId } from '@/app/composables/useWorkflowId';
import AssistantToastAction from '@/features/ai/instanceAi/components/AssistantToastAction.vue';
import { useInstanceAiReady } from '@/features/ai/instanceAi/composables/useInstanceAiAvailability';
import { useInstanceAiHandoffCapability } from '@/features/ai/instanceAi/composables/useInstanceAiHandoffCapability';
import {
	WORKFLOW_ERROR_NUDGE_TOAST_CLASS,
	dismissWorkflowErrorNudge,
	isWorkflowErrorNudgeVisible,
	workflowErrorNudgeWorkflowId,
} from '../composables/useWorkflowErrorNudge';
import {
	trackErrorToastFixWithAssistantClick,
	trackFixWithAssistantNudgeViewed,
} from '../workflowErrorNudge.telemetry';

const i18n = useI18n();
const { openWorkflow } = useInstanceAiHandoffCapability();
const instanceAiReady = useInstanceAiReady();
const currentWorkflowId = useWorkflowId();
const nudgeActive = computed(
	() =>
		instanceAiReady.value &&
		isWorkflowErrorNudgeVisible.value &&
		workflowErrorNudgeWorkflowId.value === currentWorkflowId.value,
);
const opening = ref(false);

async function onFixWithAssistant() {
	if (opening.value || !openWorkflow) return;

	trackErrorToastFixWithAssistantClick();

	opening.value = true;
	try {
		await openWorkflow('workflow_error_nudge');
		dismissWorkflowErrorNudge();
	} finally {
		opening.value = false;
	}
}
</script>

<template>
	<AssistantToastAction
		:active="nudgeActive"
		:toast-class="WORKFLOW_ERROR_NUDGE_TOAST_CLASS"
		:label="i18n.baseText('instanceAi.workflowErrorNudge.action')"
		:loading="opening"
		test-id="workflow-error-nudge-action"
		@click="onFixWithAssistant"
		@shown="trackFixWithAssistantNudgeViewed"
	/>
</template>
