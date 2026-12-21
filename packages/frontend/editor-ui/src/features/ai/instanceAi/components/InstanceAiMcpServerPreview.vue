<script setup lang="ts">
import type { AppPreviewElement } from '@n8n/api-types';
import { loadMcpServerView } from '@n8n/frontend-module-mcp-servers';
import { computed, defineAsyncComponent, useTemplateRef, watch } from 'vue';

import { useArtifactThread } from '@/features/ai/instanceAi/artifactThread';
import { isMcpServerInLiveTurn } from '@/features/ai/instanceAi/canvasPreview.utils';
import { useInstanceAiStore } from '@/features/ai/instanceAi/instanceAi.store';
import AgentBuildingIndicator from './AgentBuildingIndicator.vue';

const props = defineProps<{
	projectId: string;
	serverId: string;
	refreshKey: number;
}>();

const emit = defineEmits<{
	deleted: [serverId: string];
	nameChange: [name: string];
}>();

const McpServerView = defineAsyncComponent(loadMcpServerView);
const serverView = useTemplateRef<{ refresh: () => Promise<void> }>('serverView');

const thread = useArtifactThread();
const store = useInstanceAiStore();

function addElementToChat(appId: string, element: AppPreviewElement) {
	store.stageElement({ ...element, type: 'element', appId, mcpServerId: props.serverId });
	store.requestComposerFocus();
}

// The prompt starts processing before the first server tool call arrives.
const showBuildingIndicator = computed(
	() =>
		isMcpServerInLiveTurn(thread.artifactTurns, props.serverId) ||
		(thread.activeArtifactId === props.serverId && (thread.isSendingMessage || thread.isStreaming)),
);

watch(
	() => props.refreshKey,
	async () => await serverView.value?.refresh(),
);
</script>

<template>
	<div :class="$style.root">
		<Transition name="agent-building-indicator">
			<AgentBuildingIndicator v-if="showBuildingIndicator" />
		</Transition>
		<McpServerView
			ref="serverView"
			:key="serverId"
			artifact-mode
			:artifact-project-id="projectId"
			:artifact-server-id="serverId"
			:selected-element-app-id="store.composerElementAppIdFor(serverId)"
			data-test-id="instance-ai-mcp-server-preview"
			@element-selected="addElementToChat"
			@deleted="emit('deleted', $event)"
			@name-change="emit('nameChange', $event)"
		/>
	</div>
</template>

<style lang="scss" module>
.root {
	position: relative;
	height: 100%;
	min-height: 0;
}
</style>
