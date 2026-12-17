<!-- Experiment cleanup (P-GROX-1970 manual workflow runs on its own) -->
<!-- Puts "Make it run on its own" in the success toast of a manual workflow. -->
<script setup lang="ts">
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';

import { useWorkflowId } from '@/app/composables/useWorkflowId';
import AssistantToastAction from '@/features/ai/instanceAi/components/AssistantToastAction.vue';
import { MANUAL_WORKFLOW_TOAST_CLASS } from '@/experiments/manualWorkflowRunsOnItsOwn/constants';
import { useManualWorkflowRunsOnItsOwnHandoff } from '@/experiments/manualWorkflowRunsOnItsOwn/composables/useManualWorkflowRunsOnItsOwnHandoff';
import { useManualWorkflowRunsOnItsOwnStore } from '@/experiments/manualWorkflowRunsOnItsOwn/stores/manualWorkflowRunsOnItsOwn.store';

const i18n = useI18n();
const store = useManualWorkflowRunsOnItsOwnStore();
const { openFromCanvas } = useManualWorkflowRunsOnItsOwnHandoff();
const currentWorkflowId = useWorkflowId();

const active = computed(
	() => !!store.toastWorkflow && store.toastWorkflow.id === currentWorkflowId.value,
);
const opening = ref(false);

async function onClick() {
	const workflow = store.toastWorkflow;
	if (opening.value || !workflow) return;
	opening.value = true;
	try {
		await openFromCanvas(workflow);
		store.closeToastAfterClick();
	} finally {
		opening.value = false;
	}
}
</script>

<template>
	<AssistantToastAction
		:active="active"
		:toast-class="MANUAL_WORKFLOW_TOAST_CLASS"
		:label="i18n.baseText('experiments.manualWorkflowRunsOnItsOwn.toast.action')"
		:loading="opening"
		test-id="manual-workflow-runs-on-its-own-toast-action"
		@click="onClick"
	/>
</template>
