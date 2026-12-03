<script lang="ts">
const reportedShown = new Set<string>();
</script>

<script setup lang="ts">
import { computed, inject } from 'vue';
import { N8nButton, N8nCallout, N8nText } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useTelemetry } from '@n8n/composables/useTelemetry';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useSessionStorage } from '@vueuse/core';
import { useRouter } from 'vue-router';

import { useAgentPermissions } from '@/features/agents/composables/useAgentPermissions';
import {
	AGENT_BUILDER_VIEW,
	NEW_SESSION_PARAM,
	OPEN_PREVIEW_PARAM,
} from '@/features/agents/constants';
import { stashAgentPreviewHandoff } from '@/features/agents/utils/agentPreviewHandoff';
import type { ToolCall } from '@/features/ai/shared/agentsChat/types';

import { ASSISTANT_AGENT_PROJECT_ID } from './assistantAgentThreads';
import { ASSISTANT_AGENT_HOST_SEND, getAgentSuggestion } from './assistantAgentSuggestion';

const props = defineProps<{ toolCall: ToolCall }>();

const i18n = useI18n();
const router = useRouter();
const telemetry = useTelemetry();

const suggestion = computed(() => getAgentSuggestion(props.toolCall));
const projectId = inject(ASSISTANT_AGENT_PROJECT_ID, undefined);
const hostSend = inject(ASSISTANT_AGENT_HOST_SEND, undefined);
const { canExecute } = useAgentPermissions(() => projectId);

// What the user chose, kept for the tab so the card stays answered after a reload or a way back.
const answer = useSessionStorage<'sent' | 'declined' | ''>(
	`N8N_ASSISTANT_AGENT_SUGGESTION:${props.toolCall.toolCallId}`,
	'',
);

const canSend = computed(() => Boolean(projectId) && canExecute.value);
const canDecline = computed(() => hostSend !== undefined);

// The chat mounts a card again when it reloads the history, so each card reports once.
if (suggestion.value && !answer.value && !reportedShown.has(props.toolCall.toolCallId)) {
	reportedShown.add(props.toolCall.toolCallId);
	telemetry.track(TELEMETRY_EVENT.AGENTS.ASSISTANT_SUGGESTED_AGENT_HANDOVER, {
		agent_id: suggestion.value.agentId,
	});
}

function onSend() {
	const current = suggestion.value;
	if (!current || !projectId || !canSend.value) return;
	// The message waits in the tab, and the builder sends it once its preview chat is open.
	stashAgentPreviewHandoff(projectId, current.agentId, current.message);
	answer.value = 'sent';
	telemetry.track(TELEMETRY_EVENT.AGENTS.USER_RESPONDED_TO_ASSISTANT_AGENT_SUGGESTION, {
		agent_id: current.agentId,
		action: 'send_to_agent',
	});
	void router.push({
		name: AGENT_BUILDER_VIEW,
		params: { projectId, agentId: current.agentId },
		query: { [OPEN_PREVIEW_PARAM]: 'true', [NEW_SESSION_PARAM]: 'true' },
	});
}

function onHandleHere() {
	const current = suggestion.value;
	if (!current || !hostSend) return;
	answer.value = 'declined';
	telemetry.track(TELEMETRY_EVENT.AGENTS.USER_RESPONDED_TO_ASSISTANT_AGENT_SUGGESTION, {
		agent_id: current.agentId,
		action: 'handle_here',
	});
	hostSend({
		text: i18n.baseText('instanceAi.assistantAgent.agentSuggestion.declinedMessage'),
		prefillType: 'handoff_agent_suggestion_declined',
	});
}
</script>

<template>
	<div v-if="suggestion" data-testid="assistant-agent-suggestion">
		<N8nText v-if="answer === 'sent'" size="small" color="text-light" tag="p">
			{{
				i18n.baseText('instanceAi.assistantAgent.agentSuggestion.sent', {
					interpolate: { agent: suggestion.agentName },
				})
			}}
		</N8nText>
		<N8nText v-else-if="answer === 'declined'" size="small" color="text-light" tag="p">
			{{ i18n.baseText('instanceAi.assistantAgent.agentSuggestion.declined') }}
		</N8nText>
		<!-- A user who cannot run the agent gets the reason as text, not a button that does nothing. -->
		<N8nText v-else-if="!canSend" size="small" color="text-light" tag="p">
			{{
				i18n.baseText('instanceAi.assistantAgent.agentSuggestion.noAccess', {
					interpolate: { agent: suggestion.agentName },
				})
			}}
		</N8nText>
		<N8nCallout v-else theme="info" icon="bot" slim :class="$style.card">
			{{
				i18n.baseText('instanceAi.assistantAgent.agentSuggestion.question', {
					interpolate: { agent: suggestion.agentName },
				})
			}}
			<template #trailingContent>
				<div :class="$style.actions">
					<N8nButton size="small" data-testid="assistant-agent-suggestion-send" @click="onSend">
						{{
							i18n.baseText('instanceAi.assistantAgent.agentSuggestion.send', {
								interpolate: { agent: suggestion.agentName },
							})
						}}
					</N8nButton>
					<N8nButton
						v-if="canDecline"
						size="small"
						variant="outline"
						data-testid="assistant-agent-suggestion-decline"
						@click="onHandleHere"
					>
						{{ i18n.baseText('instanceAi.assistantAgent.agentSuggestion.handleHere') }}
					</N8nButton>
				</div>
			</template>
		</N8nCallout>
	</div>
</template>

<style lang="scss" module>
.card {
	align-self: stretch;
	flex-direction: column;
	align-items: stretch;
	gap: var(--spacing--2xs);
}

.actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: flex-end;
	gap: var(--spacing--2xs);
}
</style>
