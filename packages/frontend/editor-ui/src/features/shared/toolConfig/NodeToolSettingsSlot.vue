<script setup lang="ts">
import type {
	SlotNodeToolSettingsInstance,
	SlotNodeToolSettingsProps,
} from '@n8n/frontend-module-sdk';
import type { INode } from 'n8n-workflow';
import { computed, inject, onBeforeUnmount, onUnmounted, provide, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import { ParameterInputModalContextKey } from '@/app/constants/injectionKeys';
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
}>();

const uiStore = useUIStore();
const projectsStore = useProjectsStore();
const route = useRoute();
let projectBeforeUnmount = projectsStore.currentProject;
const contentRef = ref<InstanceType<typeof AgentToolConfigNodeContent> | null>(null);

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
	getNodeTypeDescription: () => contentRef.value?.getNodeTypeDescription() ?? null,
	getTabOptions: () =>
		(contentRef.value?.tabOptions ?? []).map(({ value, label }) => ({ value, label })),
	handleChangeName: (name) => contentRef.value?.handleChangeName(name),
});
</script>

<template>
	<AgentToolConfigNodeContent
		ref="contentRef"
		:initial-node="props.initialNode"
		:existing-tool-names="props.existingToolNames"
		:project-id="props.projectId"
		:hidden-parameters="props.hiddenParameters"
		:parameter-issues="props.parameterIssues"
		:from-ai-disabled-parameters="props.fromAiDisabledParameters"
		:read-only="props.readOnly"
		:active-tab="props.activeTab"
		:class="$style.panel"
		@update:valid="emit('update:valid', $event)"
		@update:node-name="emit('update:node-name', $event)"
		@update:node="emit('update:node', $event)"
	/>
</template>

<style lang="scss" module>
.panel {
	:global(.ndv-connection-hint-notice) {
		display: none;
	}
}
</style>
