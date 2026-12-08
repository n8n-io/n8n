<script setup lang="ts">
import { computed, ref } from 'vue';

import N8nChatActionCard from '@/features/agents/components/interactive/N8nChatActionCard.vue';
import type { N8nChatResumeValue } from '@/features/ai/shared/agentsChat/n8nChatInteraction';
import type { ToolCall } from '@/features/ai/shared/agentsChat/types';

import { useArtifactThread } from '@/features/ai/instanceAi/artifactThread';
import { INSTANCE_AI_PREFILL_TYPE_FALLBACK } from '@/features/ai/instanceAi/prefills';
import { parseRenderCard, renderCardActionToPrompt } from '@/features/ai/instanceAi/richCard.utils';

const props = defineProps<{
	toolCall: ToolCall;
}>();

const thread = useArtifactThread();
const resolvedValue = ref<N8nChatResumeValue | undefined>(undefined);

const cardInput = computed(() => parseRenderCard(props.toolCall.output, props.toolCall.input));
const disabled = computed(
	() => resolvedValue.value !== undefined || thread.isStreaming || thread.isSendingMessage,
);

function onSubmit(resumeData: N8nChatResumeValue) {
	if (!cardInput.value || disabled.value) return;
	resolvedValue.value = resumeData;
	const prompt = renderCardActionToPrompt(cardInput.value, resumeData);
	void thread.sendMessage(prompt, {
		authorship: { kind: 'prefill', prefillType: INSTANCE_AI_PREFILL_TYPE_FALLBACK },
	});
}
</script>

<template>
	<N8nChatActionCard
		v-if="cardInput"
		:input="cardInput"
		:resolved-value="resolvedValue"
		:disabled="disabled"
		@submit="onSubmit"
	/>
</template>
