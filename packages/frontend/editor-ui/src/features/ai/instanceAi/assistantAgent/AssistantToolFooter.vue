<script setup lang="ts">
import { computed, inject } from 'vue';

import type { ToolCall } from '@/features/ai/shared/agentsChat/types';

import AssistantArtifactCard from './AssistantArtifactCard.vue';
import { ASSISTANT_NODE_VERSION_CHANGES } from './assistantArtifactCards';
import AssistantNodeVersionChanges from './AssistantNodeVersionChanges.vue';

const props = defineProps<{ toolCall: ToolCall }>();

const versionChanges = inject(ASSISTANT_NODE_VERSION_CHANGES, undefined);
const changes = computed(() => versionChanges?.value.get(props.toolCall.toolCallId));
</script>

<template>
	<div :class="$style.footer">
		<AssistantArtifactCard :tool-call="toolCall" />
		<AssistantNodeVersionChanges v-if="changes" :changes="changes" />
	</div>
</template>

<style lang="scss" module>
.footer {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}
</style>
