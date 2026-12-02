<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { useToast } from '@n8n/composables/useToast';
import { VIEWS } from '@/app/constants';
import { useI18n } from '@n8n/i18n';
import {
	createWorkflowDocumentId,
	useWorkflowDocumentStore,
} from '@/app/stores/workflowDocument.store';
import { useWorkflowExecutionStateStore } from '@/app/stores/workflowExecutionState.store';
import type { IExecutionResponse } from '@/features/execution/executions/executions.types';
import { useExecutionsStore } from '@/features/execution/executions/executions.store';
import HealedStepsBanner from '@/features/execution/healing/components/HealedStepsBanner.vue';

const props = defineProps<{ execution: IExecutionResponse }>();

const i18n = useI18n();
const router = useRouter();
const toast = useToast();
const executionsStore = useExecutionsStore();

// Apply changes the workflow in the editor, not the snapshot that this run used.
const editorDocumentStore = computed(() =>
	useWorkflowDocumentStore(createWorkflowDocumentId(props.execution.workflowId)),
);

const isLatest = computed(
	() =>
		executionsStore.executionsByWorkflowId[props.execution.workflowId]?.[0]?.id ===
		props.execution.id,
);

const blockedReason = computed(() => {
	if (props.execution.status !== 'success') {
		return i18n.baseText('browserScript.healed.blocked.failed');
	}
	return isLatest.value ? undefined : i18n.baseText('browserScript.healed.blocked.old');
});

// The change stays an unsaved edit in the editor. The user sees it on the canvas and decides to save.
async function onApplied(count: number) {
	// Show this run on the canvas, so the repaired nodes carry the same marks as after a run there.
	useWorkflowExecutionStateStore(
		createWorkflowDocumentId(props.execution.workflowId),
	).setWorkflowExecutionData(props.execution);
	toast.showMessage({
		type: 'success',
		title: i18n.baseText('browserScript.healed.applied', {
			interpolate: { count: String(count) },
		}),
	});
	await router.push({
		name: VIEWS.WORKFLOW,
		params: { workflowId: props.execution.workflowId },
	});
}
</script>

<template>
	<HealedStepsBanner
		:run-data="execution.data?.resultData.runData"
		:document-store="editorDocumentStore"
		:blocked-reason="blockedReason"
		@applied="onApplied"
	/>
</template>
