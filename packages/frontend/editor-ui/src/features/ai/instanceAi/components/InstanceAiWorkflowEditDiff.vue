<script lang="ts" setup>
import { ref, watch } from 'vue';
import type { InstanceAiWorkflowEditPreview } from '@n8n/api-types';
import { N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { NodeHelpers, type INode } from 'n8n-workflow';

import type { IWorkflowDb } from '@/Interface';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useWorkflowsListStore } from '@/app/stores/workflowsList.store';
import WorkflowDiffView from '@/features/workflows/workflowDiff/WorkflowDiffView.vue';
import { buildEditDiffWorkflows } from '../utils/workflowEditPreview';

const props = defineProps<{
	workflowId: string;
	proposed: InstanceAiWorkflowEditPreview;
}>();

const emit = defineEmits<{
	/** The saved workflow could not be loaded, so there is nothing to compare with. */
	unavailable: [];
}>();

const i18n = useI18n();
const nodeTypesStore = useNodeTypesStore();
const workflowsListStore = useWorkflowsListStore();

const currentWorkflow = ref<IWorkflowDb>();
const proposedWorkflow = ref<IWorkflowDb>();

/** Fills in default parameters, so both sides of the diff have the same shape. */
function resolveNodeDefaults(nodes: INode[]): INode[] {
	return nodes.map((node) => {
		const nodeType = nodeTypesStore.getNodeType(node.type, node.typeVersion);
		if (!nodeType) return node;
		const parameters = NodeHelpers.getNodeParameters(
			nodeType.properties ?? [],
			node.parameters,
			true,
			false,
			node,
			nodeType,
		);
		return { ...node, parameters: parameters ?? {} };
	});
}

let loadId = 0;

async function load() {
	const currentLoadId = ++loadId;
	currentWorkflow.value = undefined;
	proposedWorkflow.value = undefined;
	try {
		const [saved] = await Promise.all([
			workflowsListStore.fetchWorkflow(props.workflowId),
			nodeTypesStore.loadNodeTypesIfNotLoaded(),
		]);
		if (currentLoadId !== loadId) return;

		const workflows = buildEditDiffWorkflows(saved, props.proposed, resolveNodeDefaults);
		currentWorkflow.value = workflows.current;
		proposedWorkflow.value = workflows.proposed;
	} catch {
		if (currentLoadId === loadId) emit('unavailable');
	}
}

watch(() => [props.workflowId, props.proposed], load, { immediate: true });
</script>

<template>
	<div :class="$style.container" data-test-id="instance-ai-workflow-edit-diff">
		<WorkflowDiffView
			v-if="currentWorkflow && proposedWorkflow"
			:source-workflow="currentWorkflow"
			:target-workflow="proposedWorkflow"
			:source-label="i18n.baseText('instanceAi.workflowEditDiff.current')"
			:target-label="i18n.baseText('instanceAi.workflowEditDiff.proposed')"
			canvas-id-prefix="instance-ai-edit"
			reverse-layout
			hide-title
			show-fullscreen-button
			require-canvas-focus
		/>
		<div v-else :class="$style.state">
			<N8nText color="text-base">{{
				i18n.baseText('instanceAi.workflowEditDiff.loading')
			}}</N8nText>
		</div>
	</div>
</template>

<style lang="scss" module>
.container {
	display: flex;
	flex-direction: column;
	height: 100%;
}

.state {
	display: flex;
	align-items: center;
	justify-content: center;
	height: 100%;
}
</style>
