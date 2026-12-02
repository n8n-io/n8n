<script setup lang="ts">
import { computed } from 'vue';
import { isTerminalExecutionStatus } from 'n8n-workflow';
import { useI18n } from '@n8n/i18n';
import { useToast } from '@n8n/composables/useToast';
import { injectWorkflowDocumentStore } from '@/app/stores/workflowDocument.store';
import { injectWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import HealedStepsBanner from '@/features/execution/healing/components/HealedStepsBanner.vue';

const i18n = useI18n();
const toast = useToast();
const executionState = injectWorkflowExecutionStateStore();
const documentStore = injectWorkflowDocumentStore();

const execution = computed(() => executionState.value.activeExecution);
// A run that is still going has no final answer yet.
const runData = computed(() =>
	isTerminalExecutionStatus(execution.value?.status)
		? execution.value?.data?.resultData.runData
		: undefined,
);
const blockedReason = computed(() =>
	execution.value?.status === 'success'
		? undefined
		: i18n.baseText('browserScript.healed.blocked.failed'),
);

// The canvas keeps the change as an unsaved edit, so the user can still undo it.
function onApplied(count: number) {
	toast.showMessage({
		type: 'success',
		title: i18n.baseText('browserScript.healed.applied', {
			interpolate: { count: String(count) },
		}),
	});
}
</script>

<template>
	<HealedStepsBanner
		:run-data="runData"
		:document-store="documentStore"
		:blocked-reason="blockedReason"
		@applied="onApplied"
	/>
</template>
