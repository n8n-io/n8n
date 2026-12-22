<script setup lang="ts">
/**
 * Thumbs up and thumbs down under the agent's last reply in the test chat.
 *
 * - Thumbs up keeps the chat as an example (a gold case), the same as "Mark as example" in the
 *   Sessions list. A second click removes it. A chat that failed can't be an example.
 * - Thumbs down sends the chat to the assistant to fix the agent, when the assistant is there.
 *
 * Until the agent has its first example, "Did this go well?" shows above the buttons.
 */
import { N8nIconButton, N8nText, N8nTooltip } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, onMounted } from 'vue';

import { useToast } from '@n8n/composables/useToast';
import { useAgentGoldCasesStore } from '@/features/agents/agentGoldCases.store';
import AgentGoldCaseToggle from '@/features/agents/components/AgentGoldCaseToggle.vue';

const props = defineProps<{
	projectId: string;
	agentId: string;
	/** The test chat. The gold-case API names it by its thread id. */
	sessionId: string;
	/** The last run of the chat failed. */
	failed?: boolean;
	/** The assistant can take the chat. Without it, thumbs down does not show. */
	canSendToAssistant?: boolean;
}>();

const emit = defineEmits<{ sendToAssistant: [] }>();

const i18n = useI18n();
const toast = useToast();
const goldCasesStore = useAgentGoldCasesStore();

const state = computed(() => goldCasesStore.stateFor(props.sessionId));
const showPrompt = computed(
	() => !goldCasesStore.loading && goldCasesStore.goldCases.length === 0,
);

// The prompt needs the examples of this agent. The test chat can open before the Quality tab loads them.
onMounted(() => {
	goldCasesStore.load(props.projectId, props.agentId).catch(() => {
		// Without the list, the prompt shows. The buttons still work.
	});
});

async function toggleExample() {
	const next = state.value === 'gold' ? 'rejected' : 'gold';
	try {
		await goldCasesStore.setState(props.projectId, props.agentId, props.sessionId, next);
	} catch (error) {
		toast.showError(error, i18n.baseText('agentSessions.goldCase.error.title'));
	}
}
</script>

<template>
	<div :class="$style.feedback" data-test-id="agent-test-chat-feedback">
		<N8nText
			v-if="showPrompt"
			step="sm"
			color="text-base"
			data-test-id="agent-test-chat-feedback-prompt"
			>{{ i18n.baseText('agentQuality.feedback.prompt') }}</N8nText
		>
		<span :class="$style.buttons">
			<N8nTooltip
				v-if="failed && state !== 'gold'"
				placement="bottom"
				:content="i18n.baseText('agentQuality.feedback.failed')"
			>
				<AgentGoldCaseToggle :state="state" variant="thumb" disabled />
			</N8nTooltip>
			<AgentGoldCaseToggle v-else :state="state" variant="thumb" @toggle="toggleExample" />
			<N8nTooltip
				v-if="canSendToAssistant"
				placement="bottom"
				:content="i18n.baseText('agentQuality.feedback.bad')"
			>
				<N8nIconButton
					variant="ghost"
					size="small"
					icon="thumbs-down"
					:class="$style.thumbDown"
					:aria-label="i18n.baseText('agentQuality.feedback.bad')"
					data-test-id="agent-test-chat-feedback-down"
					@click="emit('sendToAssistant')"
				/>
			</N8nTooltip>
			<!-- TODO: without the assistant, thumbs down has nothing to do yet. -->
		</span>
	</div>
</template>

<style module lang="scss">
.feedback {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--4xs);
	margin-top: var(--spacing--2xs);
}

.buttons {
	display: flex;
	align-items: center;
	gap: var(--spacing--4xs);
	margin-inline-start: calc(-1 * var(--spacing--4xs));
}

// The same quiet look as the thumbs up next to it.
.thumbDown {
	--button--color: var(--text-color--subtler);
	--button--font-size: var(--font-size--lg);

	&:hover:not(:disabled) {
		--button--color: var(--text-color);
	}
}
</style>
