<script setup lang="ts">
import {
	MANAGED_CREDENTIAL_TOKEN,
	type AgentChatMode,
	type SimulateUserGoal,
} from '@n8n/api-types';
import {
	N8nButton,
	N8nCallout,
	N8nCard,
	N8nChatMessage,
	N8nIcon,
	N8nText,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, inject, onMounted, ref, useTemplateRef, watch } from 'vue';

import { suggestSimulationGoals } from '@/features/agents/composables/useAgentApi';
import { deriveAgentStatus } from '@/features/agents/composables/agentTelemetry.utils';
import {
	MAX_SIMULATED_MESSAGES,
	useSimulatedConversation,
} from '@/features/agents/composables/useSimulatedConversation';
import type {
	AgentContinueLoadedEvent,
	AgentUsageUpdate,
	AgentSendToAssistantEvent,
	AgentJsonConfig,
	AgentResource,
} from '@/features/agents/types';
import type { BudgetAmountField } from '@/features/agents/utils/budget-config';
import AiTypingIndicator from '@/features/ai/shared/components/AiTypingIndicator.vue';
import AgentChatActivity from './AgentChatActivity.vue';
import AgentChatEmptyState from './AgentChatEmptyState.vue';
import AgentChatPanel from './AgentChatPanel.vue';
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
		initialPrompt?: string;
		showTestScenarios?: boolean;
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
	},
);

const emit = defineEmits<{
	'continue-loaded': [event: AgentContinueLoadedEvent];
	'usage-updated': [event: AgentUsageUpdate];
	'session-created': [sessionId: string];
	'open-build': [];
	'send-to-assistant': [event?: AgentSendToAssistantEvent];
	'initial-consumed': [];
	'message-sent': [];
	'new-session': [];
	'first-user-message': [text: string | undefined];
}>();

const i18n = useI18n();
const inputDraft = ref('');
const showGoalForm = ref(false);
const goalDraft = ref('');
const suggestedGoals = ref<SimulateUserGoal[]>([]);
const isLoadingGoals = ref(false);
const rootStore = useRootStore();
const chatPanel = useTemplateRef<InstanceType<typeof AgentChatPanel>>('chatPanel');
const {
	status: simulationStatus,
	goal: simulationGoal,
	sentCount: simulationSentCount,
	errorMessage: simulationError,
	phase: simulationPhase,
	toolCalls: simulationToolCalls,
	toolCallsMessageIndex: simulationToolCallsMessageIndex,
	ownsToolCalls: simulationOwnsToolCalls,
	start: startSimulation,
	pause: pauseSimulation,
	dismiss: dismissSimulation,
} = useSimulatedConversation({
	projectId: computed(() => props.projectId),
	agentId: computed(() => props.agentId),
	chatPanel,
});
const isSimulating = computed(() => simulationStatus.value === 'running');
const simulationBanner = computed(() => {
	const interpolate = {
		goal: simulationGoal.value ?? '',
		count: String(simulationSentCount.value),
		max: String(MAX_SIMULATED_MESSAGES),
		error: simulationError.value ?? '',
	};
	switch (simulationStatus.value) {
		case 'running':
			return {
				theme: 'info' as const,
				text: simulationGoal.value
					? i18n.baseText('agents.simulation.running', { interpolate })
					: i18n.baseText('agents.simulation.runningNoGoal'),
			};
		case 'paused':
			return { theme: 'warning' as const, text: i18n.baseText('agents.simulation.paused') };
		case 'goalReached':
			return {
				theme: 'success' as const,
				text: i18n.baseText('agents.simulation.goalReached', { interpolate }),
			};
		case 'limitReached':
			return {
				theme: 'warning' as const,
				text: i18n.baseText('agents.simulation.limitReached', { interpolate }),
			};
		case 'needsAnswer':
			return { theme: 'warning' as const, text: i18n.baseText('agents.simulation.needsAnswer') };
		case 'error':
			return {
				theme: 'danger' as const,
				text: i18n.baseText('agents.simulation.failed', { interpolate }),
			};
		default:
			return undefined;
	}
});

/**
 * Loads the goal suggestions ahead of the click on the simulation entry, so the card has them
 * at once. A failure leaves only the free input, and opening the card retries.
 */
async function loadSuggestedGoals() {
	if (isLoadingGoals.value || suggestedGoals.value.length) return;
	isLoadingGoals.value = true;
	try {
		const { goals } = await suggestSimulationGoals(
			rootStore.restApiContext,
			props.projectId,
			props.agentId,
		);
		suggestedGoals.value = goals;
	} catch {
		suggestedGoals.value = [];
	} finally {
		isLoadingGoals.value = false;
	}
}

onMounted(() => {
	void loadSuggestedGoals();
});

watch(
	() => props.agentId,
	() => {
		suggestedGoals.value = [];
		void loadSuggestedGoals();
	},
);

watch(showGoalForm, (visible) => {
	if (visible) void loadSuggestedGoals();
});

function onStartSimulation(goal: string = goalDraft.value, firstMessage?: string) {
	showGoalForm.value = false;
	void startSimulation(goal, firstMessage);
	goalDraft.value = '';
}

const canShowTestScenarios = computed(() => {
	if (!props.showTestScenarios || !props.localConfig) return false;

	return Boolean(
		props.localConfig.instructions?.trim() &&
			props.localConfig.model?.trim() &&
			props.localConfig.credential?.trim() &&
			props.localConfig.credential !== MANAGED_CREDENTIAL_TOKEN,
	);
});

function onFirstUserMessage(text: string | undefined) {
	emit('first-user-message', text);
	if (text !== undefined) emit('message-sent');
}

/** Sends an empty state's prompt without touching the user's composer draft. */
function sendHostPrompt(prompt: string) {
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
		panel.sendMessageFromOutside(prompt);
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
				:disabled="isSimulating"
				:hide-composer="isSimulating"
				:chat-mode="chatMode"
				@continue-loaded="emit('continue-loaded', $event)"
				@usage-updated="emit('usage-updated', $event)"
				@session-created="emit('session-created', $event)"
				@initial-consumed="emit('initial-consumed')"
				@open-build="emit('open-build')"
				@send-to-assistant="emit('send-to-assistant', $event)"
				@first-user-message="onFirstUserMessage"
				@new-test-run="emit('new-session')"
			>
				<template #empty-state>
					<slot v-if="$slots['empty-state']" name="empty-state" :send-prompt="sendHostPrompt" />
					<AgentTestScenariosEmptyState
						v-else-if="canShowTestScenarios"
						:project-id="projectId"
						:agent-id="agentId"
						:before-generate="beforeGenerate"
						@select="sendHostPrompt"
					/>
					<AgentChatEmptyState v-else :agent-config="localConfig">
						{{ i18n.baseText('agents.simulation.or') }}
						<N8nButton
							variant="ghost"
							size="xsmall"
							:disabled="isSimulating"
							data-test-id="agent-simulate-conversation"
							@click="showGoalForm = !showGoalForm"
						>
							{{ i18n.baseText('agents.simulation.start') }}
						</N8nButton>
						<template #below>
							<N8nCard
								v-if="showGoalForm"
								:class="$style.goalCard"
								data-test-id="agent-simulation-goal-form"
							>
								<div :class="$style.goalHeader">
									<N8nIcon icon="bot" size="medium" />
									<N8nText bold>{{ i18n.baseText('agents.simulation.card.title') }}</N8nText>
								</div>
								<N8nText size="small" color="text-light">
									{{
										i18n.baseText('agents.simulation.card.description', {
											interpolate: { max: String(MAX_SIMULATED_MESSAGES) },
										})
									}}
								</N8nText>
								<div
									v-if="isLoadingGoals || suggestedGoals.length"
									:class="$style.suggestions"
									data-test-id="agent-simulation-suggestions"
								>
									<N8nText size="small" color="text-light">
										{{ i18n.baseText('agents.simulation.suggestions.title') }}
									</N8nText>
									<N8nText v-if="isLoadingGoals" size="small" color="text-light">
										{{ i18n.baseText('agents.simulation.suggestions.loading') }}
									</N8nText>
									<button
										v-for="(suggestion, index) in suggestedGoals"
										:key="suggestion.message"
										type="button"
										:class="$style.suggestion"
										:data-test-id="`agent-simulation-suggestion-${index}`"
										@click="onStartSimulation(suggestion.goal, suggestion.message)"
									>
										<span :class="$style.suggestionIcon">
											<N8nIcon icon="sparkles" size="medium" />
										</span>
										<span>{{ suggestion.message }}</span>
									</button>
								</div>
								<textarea
									v-model="goalDraft"
									:class="$style.goalTextarea"
									rows="4"
									:placeholder="i18n.baseText('agents.simulation.goal.placeholder')"
									data-test-id="agent-simulation-goal-input"
									@keydown.meta.enter="onStartSimulation()"
									@keydown.ctrl.enter="onStartSimulation()"
								/>
								<div :class="$style.goalActions">
									<N8nButton variant="ghost" size="small" @click="showGoalForm = false">
										{{ i18n.baseText('agents.simulation.goal.cancel') }}
									</N8nButton>
									<N8nButton
										size="small"
										data-test-id="agent-simulation-goal-start"
										@click="onStartSimulation()"
									>
										{{ i18n.baseText('agents.simulation.goal.start') }}
									</N8nButton>
								</div>
							</N8nCard>
						</template>
					</AgentChatEmptyState>
				</template>
				<template v-if="simulationBanner || $slots['above-input']" #above-input>
					<slot v-if="$slots['above-input']" name="above-input" />
					<N8nCallout
						v-if="simulationBanner"
						:theme="simulationBanner.theme"
						data-test-id="agent-simulation-banner"
						:data-simulation-status="simulationStatus"
					>
						{{ simulationBanner.text }}
						<template #trailingContent>
							<N8nButton
								v-if="isSimulating"
								variant="outline"
								size="xsmall"
								data-test-id="agent-simulation-pause"
								@click="pauseSimulation"
							>
								{{ i18n.baseText('agents.simulation.pause') }}
							</N8nButton>
							<N8nButton v-else variant="ghost" size="xsmall" @click="dismissSimulation">
								{{ i18n.baseText('agents.simulation.dismiss') }}
							</N8nButton>
						</template>
					</N8nCallout>
				</template>
				<template v-if="simulationStatus !== 'idle'" #inline-offers>
					<div :class="$style.simulationTurn" data-test-id="agent-simulation-turn">
						<div v-if="isSimulating && simulationPhase === 'thinking'" :class="$style.pendingRow">
							<N8nChatMessage role="user">
								<div :class="$style.pendingMessage" data-test-id="agent-simulation-pending">
									<AiTypingIndicator />
									<N8nText size="small" color="text-light">
										{{ i18n.baseText('agents.simulation.thinking') }}
									</N8nText>
								</div>
							</N8nChatMessage>
						</div>
						<AgentChatActivity
							v-if="simulationToolCalls.length && simulationToolCallsMessageIndex === undefined"
							:tool-calls="simulationToolCalls"
							:project-id="projectId"
							:agent-id="agentId"
							data-test-id="agent-simulation-tool-calls"
						/>
					</div>
				</template>
				<template
					v-if="simulationToolCallsMessageIndex !== undefined"
					#user-message-footer="{ message }"
				>
					<AgentChatActivity
						v-if="simulationOwnsToolCalls(message.id)"
						:tool-calls="simulationToolCalls"
						:project-id="projectId"
						:agent-id="agentId"
						data-test-id="agent-simulation-tool-calls"
					/>
				</template>
				<template v-if="$slots['composer-start']" #composer-start>
					<slot name="composer-start" />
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

.goalCard {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	width: min(520px, 92%);
	margin-top: var(--spacing--md);
	padding: var(--spacing--md);
	text-align: left;
	border-color: var(--border-color--strong);
}

.goalHeader {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}

.suggestions {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	margin-bottom: var(--spacing--md);
}

.suggestion {
	display: flex;
	align-items: flex-start;
	gap: var(--spacing--sm);
	padding: var(--spacing--sm) var(--spacing--md);
	font: inherit;
	font-size: var(--font-size--sm);
	line-height: var(--line-height--xl);
	text-align: left;
	color: var(--text-color);
	background: var(--background--surface);
	border: var(--border-width) var(--border-style) var(--border-color);
	border-radius: var(--radius--lg);
	box-shadow: var(--shadow--xs);
	cursor: pointer;
	transition: border-color 0.15s ease;

	&:hover {
		border-color: var(--color--primary);
	}
}

.suggestionIcon {
	display: flex;
	flex-shrink: 0;
	align-items: center;
	justify-content: center;
	width: var(--spacing--xl);
	height: var(--spacing--xl);
	color: var(--color--white);
	background: var(--assistant--color--highlight-gradient);
	border-radius: var(--radius--lg);
}

.goalTextarea {
	width: 100%;
	min-height: 120px;
	resize: vertical;
	padding: var(--spacing--xs) var(--spacing--sm);
	font: inherit;
	line-height: var(--line-height--xl);
	color: var(--text-color);
	background: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius);
}

.goalActions {
	display: flex;
	justify-content: flex-end;
	gap: var(--spacing--xs);
	margin-top: var(--spacing--3xs);
}

.simulationTurn {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
}

.pendingRow {
	display: flex;
	justify-content: flex-end;
	width: 100%;
}

.pendingMessage {
	white-space: nowrap;
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.chatFrame {
	width: 100%;
	min-height: 0;
	display: flex;
}
</style>
