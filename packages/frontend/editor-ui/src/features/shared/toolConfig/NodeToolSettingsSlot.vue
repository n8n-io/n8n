<script setup lang="ts">
import type {
	SlotNodeToolSettingsInstance,
	SlotNodeToolSettingsProps,
} from '@n8n/frontend-module-sdk';
import type { INode } from 'n8n-workflow';
import { computed, inject, onBeforeUnmount, provide, ref, watch } from 'vue';

import {
	ParameterInputModalContextKey,
	ResourceMapperRefreshEmptySchemaKey,
	ResourceMapperSchemaAutoRefreshKey,
} from '@/app/constants/injectionKeys';
import { useUIStore } from '@/app/stores/ui.store';
import { CREDENTIAL_EDIT_MODAL_KEY } from '@/features/credentials/credentials.constants';

import NodeToolSettingsContent from './NodeToolSettingsContent.vue';
import { DEFAULT_HIDDEN_NODE_TOOL_OPERATIONS } from './toolConfig.utils';

const props = withDefaults(defineProps<SlotNodeToolSettingsProps>(), {
	forAgent: true,
	hiddenOperations: () => DEFAULT_HIDDEN_NODE_TOOL_OPERATIONS,
	syncNodeToNdv: true,
});

const emit = defineEmits<{
	'update:valid': [valid: boolean];
	'update:node-name': [name: string];
	'update:node': [node: INode];
	'update:nested-dialog-open': [open: boolean];
}>();

defineSlots<{
	commonSettings?: () => unknown;
}>();

const uiStore = useUIStore();
const contentRef = ref<InstanceType<typeof NodeToolSettingsContent> | null>(null);

provide(ResourceMapperSchemaAutoRefreshKey, false);
provide(ResourceMapperRefreshEmptySchemaKey, true);

// Reuse an ancestor modal context when present; otherwise provide one so expanded
// parameter editors stack over a module dialog and report when they are open.
const inheritedModalContext = inject(ParameterInputModalContextKey, undefined);
const ownedParameterDialogs = ref(new Set<string>());
if (!inheritedModalContext) {
	provide(ParameterInputModalContextKey, { openDialogs: ownedParameterDialogs, appendTo: 'body' });
}

const nestedDialogOpen = computed(() => {
	const openDialogs = inheritedModalContext
		? inheritedModalContext.openDialogs.value
		: ownedParameterDialogs.value;
	return openDialogs.size > 0 || uiStore.modalsById[CREDENTIAL_EDIT_MODAL_KEY]?.open === true;
});

watch(
	nestedDialogOpen,
	(open) => {
		emit('update:nested-dialog-open', open);
	},
	{ immediate: true },
);

onBeforeUnmount(() => {
	if (nestedDialogOpen.value) {
		emit('update:nested-dialog-open', false);
	}
	ownedParameterDialogs.value.clear();
});

function handleChangeName(name: string) {
	contentRef.value?.handleChangeName(name);
}

function getNode() {
	return contentRef.value?.node ?? null;
}

function getNodeTypeDescription() {
	return contentRef.value?.nodeTypeDescription ?? null;
}

defineExpose<SlotNodeToolSettingsInstance>({
	getNode,
	getNodeTypeDescription,
	handleChangeName,
});
</script>

<template>
	<NodeToolSettingsContent
		ref="contentRef"
		:initial-node="props.initialNode"
		:existing-tool-names="props.existingToolNames"
		:hide-ask-assistant="props.hideAskAssistant"
		:project-id="props.projectId"
		:for-agent="props.forAgent"
		:hidden-operations="props.hiddenOperations"
		:hidden-parameters="props.hiddenParameters"
		:parameter-issues="props.parameterIssues"
		:from-ai-disabled-parameters="props.fromAiDisabledParameters"
		:sync-node-to-ndv="props.syncNodeToNdv"
		:read-only="props.readOnly"
		:class="$style.slot"
		@update:valid="emit('update:valid', $event)"
		@update:node-name="emit('update:node-name', $event)"
		@update:node="emit('update:node', $event)"
	>
		<template v-if="$slots.commonSettings" #commonSettings>
			<slot name="commonSettings" />
		</template>
	</NodeToolSettingsContent>
</template>

<style lang="scss" module>
.slot {
	:global(.ndv-connection-hint-notice) {
		display: none;
	}
}
</style>
