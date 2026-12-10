<script setup lang="ts">
import type {
	SlotNodeToolSettingsInstance,
	SlotNodeToolSettingsProps,
} from '@n8n/frontend-module-sdk';
import {
	RestrictedTypeCallout,
	useNodeTypeRestriction,
	useTypeAvailability,
} from '@n8n/frontend-module-type-availability-policies';
import type { INode } from 'n8n-workflow';
import { computed, inject, onBeforeUnmount, onUnmounted, provide, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import { ParameterInputModalContextKey } from '@/app/constants/injectionKeys';
import { useNodeTypesStore } from '@/app/stores/nodeTypes.store';
import { useUIStore } from '@/app/stores/ui.store';
import AgentToolConfigNodeContent from '@/features/agents/components/AgentToolConfigNodeContent.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';

const props = defineProps<SlotNodeToolSettingsProps>();

const emit = defineEmits<{
	'update:valid': [valid: boolean];
	'update:node-name': [name: string];
	'update:node': [node: INode];
	'update:nested-dialog-open': [open: boolean];
	'update:restricted': [restricted: boolean];
}>();

const uiStore = useUIStore();
const projectsStore = useProjectsStore();
const nodeTypesStore = useNodeTypesStore();
const route = useRoute();
let projectBeforeUnmount = projectsStore.currentProject;
const contentRef = ref<InstanceType<typeof AgentToolConfigNodeContent> | null>(null);

useTypeAvailability(() => props.projectId);
const { isRestricted, restriction } = useNodeTypeRestriction(() => props.initialNode.type);
const restrictedTypeName = computed(
	() => nodeTypesStore.getNodeType(props.initialNode.type)?.displayName ?? props.initialNode.type,
);
watch(isRestricted, (restricted) => emit('update:restricted', restricted), { immediate: true });

const inheritedModalContext = inject(ParameterInputModalContextKey, undefined);
const ownParameterDialogs = ref(new Set<string>());
if (!inheritedModalContext) {
	provide(ParameterInputModalContextKey, { openDialogs: ownParameterDialogs, appendTo: 'body' });
}

const nestedDialogOpen = computed(
	() =>
		(inheritedModalContext?.openDialogs ?? ownParameterDialogs).value.size > 0 ||
		uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY]?.open === true,
);

watch(nestedDialogOpen, (open) => emit('update:nested-dialog-open', open));

onBeforeUnmount(() => {
	projectBeforeUnmount = projectsStore.currentProject;
	if (nestedDialogOpen.value) emit('update:nested-dialog-open', false);
});

onUnmounted(() => {
	if (projectBeforeUnmount && route.params.projectId === projectBeforeUnmount.id) {
		projectsStore.setCurrentProject(projectBeforeUnmount);
	}
});

defineExpose<SlotNodeToolSettingsInstance>({
	getNode: () => contentRef.value?.getNode() ?? null,
	handleChangeName: (name) => contentRef.value?.handleChangeName(name),
});
</script>

<template>
	<div :class="$style.panel">
		<RestrictedTypeCallout
			v-if="isRestricted"
			surface="tool"
			:type-name="restrictedTypeName"
			:restriction="restriction"
			telemetry-source="mcp_server_tool_config"
		/>
		<AgentToolConfigNodeContent
			ref="contentRef"
			:initial-node="props.initialNode"
			:existing-tool-names="props.existingToolNames"
			:project-id="props.projectId"
			:parameter-issues="props.parameterIssues"
			:from-ai-disabled-parameters="props.fromAiDisabledParameters"
			:hidden-parameters="props.hiddenParameters"
			:hidden-issues-parameters="props.hiddenIssuesParameters"
			:read-only="props.readOnly || isRestricted"
			@update:valid="emit('update:valid', $event)"
			@update:node-name="emit('update:node-name', $event)"
			@update:node="emit('update:node', $event)"
		/>
	</div>
</template>

<style lang="scss" module>
.panel {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--md);
	overflow-x: clip;

	:global(.ndv-connection-hint-notice) {
		display: none;
	}
}
</style>
