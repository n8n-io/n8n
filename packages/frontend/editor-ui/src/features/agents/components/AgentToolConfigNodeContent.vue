<script setup lang="ts">
import { computed, provide, ref } from 'vue';
import type { INode } from 'n8n-workflow';
import { UNSUPPORTED_AGENT_NODE_TOOL_OPERATIONS } from '@n8n/api-types';

import {
	CUSTOM_API_CALL_KEY,
	ResourceMapperRefreshEmptySchemaKey,
	ResourceMapperSchemaAutoRefreshKey,
} from '@/app/constants';
import NodeToolSettingsContent, {
	type ToolSettingsTab,
} from '@/features/shared/toolConfig/NodeToolSettingsContent.vue';
import { useAgentSharedCredentials } from '@/features/agents/composables/useAgentSharedCredentials';

const HIDDEN_AGENT_NODE_TOOL_OPERATIONS = [
	...UNSUPPORTED_AGENT_NODE_TOOL_OPERATIONS,
	CUSTOM_API_CALL_KEY,
] as const;

const props = defineProps<{
	initialNode: INode;
	existingToolNames?: string[];
	projectId?: string;
	contentTestId?: string;
	hiddenParameters?: readonly string[];
	parameterIssues?: Record<string, string[]>;
	fromAiDisabledParameters?: string[];
	readOnly?: boolean;
	activeTab?: ToolSettingsTab;
}>();

const emit = defineEmits<{
	'update:valid': [valid: boolean];
	'update:node-name': [name: string];
	'update:node': [node: INode];
}>();

const contentRef = ref<InstanceType<typeof NodeToolSettingsContent> | null>(null);
// A credential shared with the agent that this user cannot use shows as blocked.
const { sharedCredentials } = useAgentSharedCredentials(() => props.projectId);
const tabOptions = computed(() => contentRef.value?.tabOptions);

provide(ResourceMapperSchemaAutoRefreshKey, false);
provide(ResourceMapperRefreshEmptySchemaKey, true);

function handleChangeName(name: string) {
	contentRef.value?.handleChangeName(name);
}

function getNode() {
	return contentRef.value?.node ?? null;
}

function getNodeTypeDescription() {
	return contentRef.value?.nodeTypeDescription ?? null;
}

defineExpose({
	getNode,
	getNodeTypeDescription,
	handleChangeName,
	tabOptions,
});
</script>

<template>
	<NodeToolSettingsContent
		ref="contentRef"
		:initial-node="props.initialNode"
		:existing-tool-names="props.existingToolNames"
		:project-id="props.projectId"
		for-agent
		:used-credentials="sharedCredentials"
		:hidden-operations="HIDDEN_AGENT_NODE_TOOL_OPERATIONS"
		:hidden-parameters="props.hiddenParameters"
		:parameter-issues="props.parameterIssues"
		:from-ai-disabled-parameters="props.fromAiDisabledParameters"
		:read-only="props.readOnly"
		:active-tab="props.activeTab"
		:sync-node-to-ndv="true"
		:data-test-id="props.contentTestId"
		@update:valid="emit('update:valid', $event)"
		@update:node-name="emit('update:node-name', $event)"
		@update:node="emit('update:node', $event)"
	/>
</template>
