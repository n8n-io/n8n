<script setup lang="ts">
import type { AgentChatMode, AgentConfigValidationIssue } from '@n8n/api-types';
import { withoutImageMarkers } from '@n8n/utils/chat-tokens';
import { computed, inject, ref, useTemplateRef, watch } from 'vue';

import { deriveAgentStatus } from '@/features/agents/composables/agentTelemetry.utils';
import { useAgentsModelComparisonFlag } from '@/features/agents/composables/useAgentsModelComparisonFlag';
import { canGenerateTestScenarios } from '@/features/agents/composables/useAgentTestScenarios';
import type {
	AgentContinueLoadedEvent,
	AgentUsageUpdate,
	AgentSendToAssistantEvent,
	AgentJsonConfig,
	AgentPreviewPrompt,
	AgentResource,
} from '@/features/agents/types';
import type { BudgetAmountField } from '@/features/agents/utils/budget-config';
import AgentChatPanel from './AgentChatPanel.vue';
import AgentTestChatFeedback from './AgentTestChatFeedback.vue';
import AgentTestScenariosEmptyState from './AgentTestScenariosEmptyState.vue';
import { AGENT_BUILDER_STANDALONE_KEY } from './agentBuilderInjectionKeys';

const standaloneBuilder = inject(AGENT_BUILDER_STANDALONE_KEY, false);

const props = withDefaults(
	defineProps<{
		visible?: boolean;
		initialized: boolean;
		projectId: string;
		agentId: string;
		agent: AgentResource | null;
		localConfig: AgentJsonConfig | null;
		connectedTriggers: string[];
		effectiveSessionId?: string;
		newSession?: boolean;
		initialPrompt?: AgentPreviewPrompt;
		showTestScenarios?: boolean;
		scheduleTestDisabledReason?: string;
		scheduleTestValidationIssues?: AgentConfigValidationIssue[];
		scheduleTestRunning?: boolean;
		placeholder?: string;
		composerHeight?: string;
		canSendToAssistant?: boolean;
		dismissedFixToolCallIds?: string[];
		beforeSend?: () => Promise<void> | void;
		beforeGenerate?: () => Promise<void> | void;
		layout?: 'page' | 'dock';
		budgetCards?: boolean;
		/** Persists a raised budget cap. Omitted when the agent is read-only. */
		increaseBudget?: (payload: { field: BudgetAmountField; amount: number }) => Promise<boolean>;
		/** Safe-testing execution mode (`'test'` or `'live'`). Omitted when safe testing is off. */
		chatMode?: AgentChatMode;
		/** Thumbs up and down under the last reply. Off for a viewer who cannot change the agent. */
		feedback?: boolean;
	}>(),
	{
		visible: true,
		newSession: false,
		showTestScenarios: false,
		beforeGenerate: undefined,
		layout: 'dock',
		dismissedFixToolCallIds: () => [],
		budgetCards: false,
		increaseBudget: undefined,
		chatMode: undefined,
		feedback: false,
	},
);

const emit = defineEmits<{
	'continue-loaded': [event: AgentContinueLoadedEvent];
	'usage-updated': [event: AgentUsageUpdate];
	'session-created': [sessionId: string];
	'open-build': [];
	'send-to-assistant': [event?: AgentSendToAssistantEvent];
	'initial-consumed': [];
	'schedule-test-run-again': [taskId: string];
	'schedule-test-chat': [];
	'message-sent': [];
	'new-session': [];
	'update:streaming': [streaming: boolean];
	'first-user-message': [text: string | undefined];
}>();

const inputDraft = ref('');
const chatPanel = useTemplateRef<InstanceType<typeof AgentChatPanel>>('chatPanel');

// The text survives a panel remount, but the files belong to the old panel.
watch(
	() => props.initialized && props.effectiveSessionId,
	() => {
		const count = chatPanel.value?.draftImageCount;
		if (count) inputDraft.value = withoutImageMarkers(inputDraft.value, count);
	},
);

// Examples come with model comparison, so the thumbs share its flag.
const isComparisonFlagEnabled = useAgentsModelComparisonFlag();
const showFeedback = computed(() => props.feedback && isComparisonFlagEnabled.value);

const canShowTestScenarios = computed(
	() => props.showTestScenarios && canGenerateTestScenarios(props.localConfig),
);

function onFirstUserMessage(text: string | undefined) {
	emit('first-user-message', text);
	if (text !== undefined) emit('message-sent');
}

/** Sends an empty state's prompt without touching the user's composer draft. */
function sendHostPrompt(prompt: string) {
	// The empty state and its focused button go away when the chat starts, so keep focus in the chat.
	chatPanel.value?.focusInput({ preventScroll: true });
	void chatPanel.value?.sendHostMessage(prompt);
}

function focusInput(options?: FocusOptions) {
	chatPanel.value?.focusInput(options);
}

async function getConversationMarkdown(): Promise<string> {
	return (await chatPanel.value?.getConversationMarkdown()) ?? '';
}

function clearBudgetStops(fields: BudgetAmountField[]) {
	chatPanel.value?.clearBudgetStops(fields);
}

watch(
	[() => props.initialPrompt, chatPanel],
	([prompt, panel]) => {
		if (!prompt || !panel) return;
		panel.sendMessageFromOutside(prompt.text, undefined, undefined, prompt.scheduleTest);
	},
	{ immediate: true, flush: 'post' },
);

defineExpose({ focusInput, getConversationMarkdown, clearBudgetStops });
</script>

<template>
	<component
		:is="layout === 'page' ? 'main' : 'div'"
		:class="[$style.previewPage, { [$style.pageLayout]: layout === 'page' }]"
		data-testid="agent-preview-chat-page"
	>
		<div :class="$style.chatFrame">
			<AgentChatPanel
				v-if="initialized && effectiveSessionId"
				:key="`preview-${effectiveSessionId}`"
				ref="chatPanel"
				v-model:input-draft="inputDraft"
				:project-id="projectId"
				:agent-id="agentId"
				:placeholder="placeholder"
				:composer-height="composerHeight"
				:attach-button-icon="standaloneBuilder ? 'plus' : 'paperclip'"
				:visible="visible"
				:background-jobs-active="visible"
				mode="inline"
				:continue-session-id="effectiveSessionId"
				:new-session="newSession"
				:agent-config="localConfig"
				:agent-status="deriveAgentStatus(agent)"
				:connected-triggers="connectedTriggers"
				:can-send-to-assistant="canSendToAssistant"
				:dismissed-fix-tool-call-ids="dismissedFixToolCallIds"
				:before-send="beforeSend"
				:budget-cards="budgetCards"
				:increase-budget="increaseBudget"
				:schedule-test-disabled-reason="scheduleTestDisabledReason"
				:schedule-test-validation-issues="scheduleTestValidationIssues"
				:schedule-test-running="scheduleTestRunning"
				:chat-mode="chatMode"
				@continue-loaded="emit('continue-loaded', $event)"
				@usage-updated="emit('usage-updated', $event)"
				@session-created="emit('session-created', $event)"
				@initial-consumed="emit('initial-consumed')"
				@schedule-test-run-again="emit('schedule-test-run-again', $event)"
				@schedule-test-chat="emit('schedule-test-chat')"
				@open-build="emit('open-build')"
				@send-to-assistant="emit('send-to-assistant', $event)"
				@first-user-message="onFirstUserMessage"
				@new-test-run="emit('new-session')"
				@update:streaming="emit('update:streaming', $event)"
			>
				<template
					v-if="$slots['empty-state'] || canShowTestScenarios"
					#empty-state="{ simulationBackend }"
				>
					<slot
						v-if="$slots['empty-state']"
						name="empty-state"
						:send-prompt="sendHostPrompt"
						:simulation-backend="simulationBackend"
					/>
					<AgentTestScenariosEmptyState
						v-else
						:project-id="projectId"
						:agent-id="agentId"
						:before-generate="beforeGenerate"
						@select="sendHostPrompt"
					/>
				</template>
				<template v-if="$slots['after-reply']" #after-reply="replyProps">
					<slot name="after-reply" v-bind="replyProps" />
				</template>
				<template v-if="showFeedback" #reply-end="{ streaming, failed }">
					<AgentTestChatFeedback
						v-if="!streaming"
						:project-id="projectId"
						:agent-id="agentId"
						:session-id="effectiveSessionId"
						:failed="failed"
						:can-send-to-assistant="canSendToAssistant"
						@send-to-assistant="emit('send-to-assistant')"
					/>
				</template>
				<template v-if="$slots['above-input']" #above-input>
					<slot name="above-input" />
				</template>
				<template v-if="$slots['composer-header']" #composer-header>
					<slot name="composer-header" />
				</template>
				<template v-if="$slots['composer-footer']" #composer-footer>
					<slot name="composer-footer" />
				</template>
			</AgentChatPanel>
		</div>
	</component>
</template>

<style lang="scss" module>
.previewPage {
	flex: 1;
	min-height: 0;
	display: flex;
	justify-content: center;
	background-color: transparent;
	overflow: hidden;
}

.pageLayout {
	background-color: var(--background--surface);
}

.chatFrame {
	width: 100%;
	min-height: 0;
	display: flex;
}
</style>
