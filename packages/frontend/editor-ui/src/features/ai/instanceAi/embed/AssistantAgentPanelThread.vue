<script lang="ts" setup>
/**
 * One thread of the embedded panel on the Assistant agent. It sends the
 * subject agent with each message: as an attachment, so the Assistant knows
 * which agent the user builds, and as the subject, which binds the thread. A
 * pending agent that the user saved since then binds as saved. It exposes the
 * same calls as `InstanceAiConversation`, so the panel treats both runtimes
 * the same.
 */
import {
	EXTENDED_PROMPT_MAX_LENGTH,
	type AgentJsonConfig,
	type InstanceAiAgentAttachment,
	type InstanceAiAttachment,
	type InstanceAiHandoffContext,
	type InstanceAiPrefillPayload,
} from '@n8n/api-types';
import { N8nChatRating } from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { computed, provide, ref, useTemplateRef, watch, type Ref } from 'vue';

import AgentChatPanel from '@/features/agents/components/AgentChatPanel.vue';
import { useN8nAssistantIdentity } from '@/features/agents/n8nChatPage/composables/useN8nAssistantIdentity';

import AssistantAtMentionPicker from '@/features/ai/assistant-at-mentions/AssistantAtMentionPicker.vue';
import { withoutAttachedResources } from '../assistantAgent/assistantMentionTokens';
import { useAssistantAgentMentions } from '../assistantAgent/useAssistantAgentMentions';
import { provideArtifactThread } from '../artifactThread';
import {
	ASSISTANT_AGENT_ACCEPTED_MIME_TYPES,
	ASSISTANT_AGENT_ID,
	ASSISTANT_AGENT_PROJECT_ID,
	ASSISTANT_AGENT_THREAD_ID,
} from '../assistantAgent/assistantAgentThreads';
import { useAssistantAgentThreadsStore } from '../assistantAgent/assistantAgentThreads.store';
import { assistantAnsweredQuestionsExtension } from '@/features/ai/instanceAi/assistantAgent/assistantAnsweredQuestions';
import { assistantAutoApprovalExtension } from '@/features/ai/instanceAi/assistantAgent/assistantAutoApproval';
import { assistantConfirmationExtension } from '../assistantAgent/assistantConfirmation';
import {
	ASSISTANT_PREFERENCE_CARDS,
	assistantPreferenceCardExtension,
	useAssistantPreferenceCards,
} from '../assistantAgent/assistantPreferenceCards';
import { assistantSharedFilesExtension } from '../assistantAgent/assistantSharedFiles';
import { provideAssistantArtifactCards } from '@/features/ai/instanceAi/assistantAgent/assistantArtifactCards';
import { useAssistantAgentFeedback } from '../assistantAgent/useAssistantAgentFeedback';
import {
	useAssistantAgentMessageTelemetry,
	type AssistantAgentSendingMessage,
} from '../assistantAgent/useAssistantAgentMessageTelemetry';
import { useAssistantAgentTurnTelemetry } from '../assistantAgent/useAssistantAgentTurnTelemetry';
import {
	ASSISTANT_AGENT_SETUP_SAVED,
	useAssistantAgentSetupSavedTelemetry,
} from '../assistantAgent/useAssistantAgentSetupSavedTelemetry';
import { useAssistantArtifactThread } from '../assistantAgent/useAssistantArtifactThread';
import ApprovalModeSelector from '@/features/ai/instanceAi/components/ApprovalModeSelector.vue';
import type { SuggestionSelectionPayload } from '../components/InstanceAiInput.vue';
import InstanceAiResourceChip from '../components/InstanceAiResourceChip.vue';
import { useAgentMutationRefresh } from '../composables/useAgentMutationRefresh';
import { useBuildingArtifactIds } from '../composables/useBuildingArtifactIds';
import {
	clearPendingComposerDraft,
	clearPendingHandoffContext,
	consumePendingFirstMessage,
	getPendingComposerDraft,
	getPendingHandoffContext,
	stashPendingComposerDraft,
	stashPendingHandoffContext,
	type PendingComposerDraft,
} from '../composables/useInstanceAiHandoff';
import {
	agentPreviewContextIcon,
	formatAgentPreviewContextLabel,
} from '../instanceAi.handoffContext';
import { useInstanceAiSettingsStore } from '../instanceAiSettings.store';
import { useAssistantSandboxFilesFlag } from '../composables/useAssistantSandboxFilesFlag';
import {
	provideAssistantSessionFiles,
	useAssistantSessionFiles,
} from '@/features/ai/instanceAi/composables/useAssistantSessionFiles';
import InstanceAiArtifactsPanel from '@/features/ai/instanceAi/components/InstanceAiArtifactsPanel.vue';
import { resolveAuthorship } from '../prefills';
import { useBuiltWorkflowViewedTelemetry } from '@/features/ai/instanceAi/useBuiltWorkflowViewedTelemetry';

const props = withDefaults(
	defineProps<{
		threadId: string;
		subject: InstanceAiAgentAttachment;
		/** True for a thread that the panel just created: it has no history to load. */
		newSession: boolean;
		placeholder?: string;
		placeholderPreview?: Readonly<Ref<string | undefined>>;
		visible?: boolean;
		composerHeight?: string;
		beforeSend?: () => Promise<void>;
		/** Centers the empty state and the composer until the new thread gets its first message. */
		centerEmptyState?: boolean;
		/** Shows the artifacts panel over the chat. */
		showArtifactsPanel?: boolean;
	}>(),
	{ visible: true, centerEmptyState: false, showArtifactsPanel: false },
);

const emit = defineEmits<{
	'update:building': [building: boolean];
	'update:working': [working: boolean];
	'message-sent': [];
	'content-change': [hasContent: boolean];
	'session-created': [];
}>();

const slots = defineSlots<{
	empty?: () => unknown;
	'composer-header'?: () => unknown;
	'composer-footer'?: () => unknown;
}>();

provide(ASSISTANT_AGENT_THREAD_ID, props.threadId);
provide(ASSISTANT_AGENT_PROJECT_ID, props.subject.projectId);

const i18n = useI18n();
const sessionFilesEnabled = useAssistantSandboxFilesFlag();
const rootStore = useRootStore();
const settingsStore = useInstanceAiSettingsStore();
const threadsStore = useAssistantAgentThreadsStore();
const identity = useN8nAssistantIdentity();
const messageTelemetry = useAssistantAgentMessageTelemetry(props.threadId);

const isNewSession = ref(props.newSession);
const agentConfig = computed<AgentJsonConfig>(() => ({
	name: identity.name.value,
	model: '',
	instructions: '',
}));

// The host stashes a starter message before it opens a new thread.
const starter = consumePendingFirstMessage(props.threadId);
// A new thread has no credit total on the server yet. Pushes add it during the turn.
if (!props.newSession) void threadsStore.loadThreadCredits(props.threadId);
let starterReferences: InstanceAiAttachment[] = starter?.attachments ?? [];
// A hand-off context goes with the next accepted message only.
const handoffContext = ref<InstanceAiHandoffContext | null>(
	starter?.context ?? getPendingHandoffContext(props.threadId),
);

/** The request fields of the current runtime, plus the agent that the user builds. */
function clientContext({ text }: { text: string }): Record<string, unknown> {
	const reserved = reservedResources();
	return {
		timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		...(rootStore.pushRef ? { pushRef: rootStore.pushRef } : {}),
		browserUseAvailable: settingsStore.isBrowserUseAvailable,
		attachments: [
			...reserved,
			...withoutAttachedResources(mentions.attachmentsFor(text), reserved),
		],
		subject: props.subject,
		...(handoffContext.value ? { context: handoffContext.value } : {}),
	};
}

function clearHandoff(): void {
	handoffContext.value = null;
	clearPendingHandoffContext(props.threadId);
	clearPendingComposerDraft(props.threadId);
}

/** Like the current runtime, removing the chip also removes the draft that the hand-off typed. */
function dismissHandoff(): void {
	const draft = getPendingComposerDraft(props.threadId);
	if (draft) panel.value?.clearDraftIfMatches(draft.text);
	clearHandoff();
}

function onMessageAccepted({
	text,
	clientContext,
}: {
	text: string;
	clientContext?: Record<string, unknown>;
}): void {
	mentions.handleSent(text);
	starterReferences = [];
	// A newer hand-off that arrived during the send stays for the next message.
	if (handoffContext.value && clientContext?.context === handoffContext.value) {
		clearHandoff();
	} else if (!handoffContext.value) {
		clearPendingComposerDraft(props.threadId);
	}
}

function onDraftCleared(): void {
	messageTelemetry.setPrefill(null);
	clearPendingComposerDraft(props.threadId);
}

/** Like the current runtime, the composer shows a pending agent preview hand-off as a chip. */
const handoffChip = computed(() => {
	const context = handoffContext.value;
	if (context?.source !== 'agent-preview') return null;
	const agentName = context.agentId === props.subject.id ? props.subject.name : undefined;
	return {
		label: formatAgentPreviewContextLabel(
			context,
			(key, options) => i18n.baseText(key, options),
			agentName,
		),
		icon: agentPreviewContextIcon(context.agentIcon),
	};
});

const panel = useTemplateRef<InstanceType<typeof AgentChatPanel>>('panel');

const feedback = useAssistantAgentFeedback({
	threadId: props.threadId,
	messages: () => panel.value?.messages ?? [],
});

const turnTelemetry = useAssistantAgentTurnTelemetry({
	threadId: props.threadId,
	isStreaming: () => panel.value?.isStreaming ?? false,
	isStreamAttached: () => panel.value?.isStreamAttached ?? false,
	isSubmitting: () => panel.value?.isSubmitting ?? false,
	hasOpenInteraction: () => panel.value?.hasOpenInteraction ?? false,
});

function onMessageSending(message: AssistantAgentSendingMessage): void {
	mentions.close();
	turnTelemetry.trackSubmit(
		messageTelemetry.trackSend(message, mentions.sentMentionCounts(message.text)),
	);
}
watch(panel, (current, previous) => {
	if (!current || previous) return;
	if (starter) {
		messageTelemetry.expectHostSend({ text: starter.message, authorship: starter.authorship });
		current.sendMessageFromOutside(starter.message);
		return;
	}
	const draft = getPendingComposerDraft(props.threadId);
	if (draft) setPrefill(draft);
});

function setPrefill(prefill: InstanceAiPrefillPayload): void {
	messageTelemetry.setPrefill(prefill);
	panel.value?.setDraft(prefill.text);
}

function onSessionCreated(): void {
	isNewSession.value = false;
	const firstMessage = panel.value?.messages.find((message) => message.role === 'user')?.content;
	void threadsStore.loadThread(props.threadId, firstMessage || undefined);
	emit('session-created');
}

// A finished turn can give the thread a title.
let wasStreaming = false;
function onStreamingChange(streaming: boolean): void {
	emit('update:working', streaming);
	if (wasStreaming && !streaming) void threadsStore.fetchRecent();
	wasStreaming = streaming;
}

const setupSavedTelemetry = useAssistantAgentSetupSavedTelemetry({
	threadId: props.threadId,
	messages: () => panel.value?.messages ?? [],
});
provide(ASSISTANT_AGENT_SETUP_SAVED, setupSavedTelemetry.expectResult);

const thread = useAssistantArtifactThread({
	threadId: props.threadId,
	projectId: props.subject.projectId,
	messages: () => panel.value?.messages ?? [],
	isStreaming: () => panel.value?.isStreaming ?? false,
	isLoadingHistory: () => panel.value?.isLoadingHistory ?? true,
	sendMessage: (text, authorship, context) => {
		messageTelemetry.expectHostSend({ text, authorship });
		panel.value?.sendMessageFromOutside(text, [], context ? { context } : undefined);
	},
});
provideArtifactThread(thread);
provideAssistantSessionFiles(
	useAssistantSessionFiles({
		projectId: () => props.subject.projectId,
		threadId: () => props.threadId,
		enabled: sessionFilesEnabled,
		isNewSession,
		isStreaming: () => panel.value?.isStreaming ?? false,
	}),
);

function reservedResources(): InstanceAiAttachment[] {
	return [...starterReferences, props.subject];
}

const mentionPicker =
	useTemplateRef<InstanceType<typeof AssistantAtMentionPicker>>('mentionPicker');
const mentionArtifacts = computed(() =>
	[...thread.producedArtifacts.values()]
		.filter((artifact) => artifact.type === 'workflow' && !artifact.archived)
		.map(({ id, name }) => ({ id, name })),
);
const mentions = useAssistantAgentMentions({
	threadId: props.threadId,
	projectId: () => props.subject.projectId,
	composer: () => panel.value,
	picker: () => mentionPicker.value,
	artifacts: () => mentionArtifacts.value,
	reservedResources,
	reservedAttachmentCount: () => reservedResources().length,
	isBlocked: () => !panel.value || panel.value.isSubmitting || panel.value.isAnsweringQuestion,
});

useBuiltWorkflowViewedTelemetry({
	threadId: props.threadId,
	artifactTurns: () => thread.artifactTurns,
	isHydratingThread: () => thread.isHydratingThread,
	runtime: 'agents',
});
useAgentMutationRefresh(thread);
const buildingArtifactIds = useBuildingArtifactIds(thread);
watch(
	() => buildingArtifactIds.value.has(props.subject.id),
	(building) => emit('update:building', building),
	{ immediate: true },
);
watch(
	() => thread.artifactTurns.some((turn) => turn.role === 'user'),
	(hasMessages) => {
		if (hasMessages) emit('message-sent');
	},
	{ immediate: true },
);

const interactionExtensions = [
	assistantConfirmationExtension,
	assistantAnsweredQuestionsExtension,
	assistantAutoApprovalExtension,
	assistantPreferenceCardExtension,
	assistantSharedFilesExtension,
	provideAssistantArtifactCards(thread),
];

provide(
	ASSISTANT_PREFERENCE_CARDS,
	useAssistantPreferenceCards({
		threadId: props.threadId,
		projectId: props.subject.projectId,
		messages: () => panel.value?.messages ?? [],
	}),
);

const hasTasks = computed(() => (thread.currentTasks?.tasks.length ?? 0) > 0);
const artifactsPanelSlot = useTemplateRef<HTMLElement>('artifactsPanelSlot');

defineExpose({
	hasTasks,
	artifactsPanelSlot,
	focus: () => panel.value?.focusInput(),
	isDirty: () => panel.value?.isDirty() ?? false,
	applyHandoff(context: InstanceAiHandoffContext, initialDraft?: PendingComposerDraft) {
		stashPendingHandoffContext(props.threadId, context);
		handoffContext.value = context;
		if (initialDraft) {
			stashPendingComposerDraft(props.threadId, initialDraft);
			setPrefill(initialDraft);
		} else {
			clearPendingComposerDraft(props.threadId);
		}
		panel.value?.focusInput();
	},
	setPrefill,
	submitSuggestion(payload: SuggestionSelectionPayload) {
		const text = payload.prompt ?? i18n.baseText(payload.promptKey);
		const prefill = { text, prefillType: payload.prefillType, prefillId: payload.suggestionId };
		messageTelemetry.expectHostSend({ text, authorship: resolveAuthorship(text, prefill) });
		panel.value?.sendMessageFromOutside(text);
	},
});
</script>

<template>
	<div :class="$style.thread">
		<AgentChatPanel
			ref="panel"
			:class="$style.chat"
			:project-id="props.subject.projectId"
			:agent-id="ASSISTANT_AGENT_ID"
			mode="inline"
			:continue-session-id="props.threadId"
			:new-session="isNewSession"
			:center-empty-state="props.centerEmptyState"
			:animate-composer-move="props.centerEmptyState"
			:agent-config="agentConfig"
			empty-state-icon="n8n-assistant"
			:accepted-mime-types="ASSISTANT_AGENT_ACCEPTED_MIME_TYPES"
			agent-status="production"
			:connected-triggers="[]"
			channel="system"
			:client-context="clientContext"
			v-model:input-draft="mentions.draft.value"
			:inline-tokens="mentions.tokenOptions.value"
			@keydown.capture="mentions.handleKeydown"
			@token-query="mentions.handleTokenQuery"
			:interaction-extensions="interactionExtensions"
			:steer-open-cards="false"
			:before-send="props.beforeSend"
			:placeholder="props.placeholder"
			:placeholder-preview="props.placeholderPreview"
			:visible="props.visible"
			autofocus
			:composer-height="props.composerHeight"
			:max-length="EXTENDED_PROMPT_MAX_LENGTH"
			data-test-id="instance-ai-embed-assistant-agent-thread"
			@content-change="emit('content-change', $event)"
			@session-created="onSessionCreated"
			@message-sending="onMessageSending"
			@stream-event="turnTelemetry.handleStreamEvent"
			@draft-cleared="onDraftCleared"
			@message-accepted="onMessageAccepted"
			@update:streaming="onStreamingChange"
		>
			<template v-if="slots.empty" #empty-state>
				<div :class="$style.emptyState">
					<slot name="empty" />
				</div>
			</template>
			<template #message-actions="{ executionId }">
				<N8nChatRating
					v-if="feedback.isRateable(executionId)"
					:rating="feedback.ratingOf(executionId)"
					@rate="feedback.rate(executionId, $event)"
				/>
			</template>
			<template v-if="handoffChip" #composer-attachments>
				<InstanceAiResourceChip
					:label="handoffChip.label"
					:icon="handoffChip.icon"
					:remove-label="i18n.baseText('generic.close')"
					test-id="instance-ai-handoff-context-chip"
					remove-test-id="instance-ai-handoff-context-chip-dismiss"
					removable
					@remove="dismissHandoff"
				/>
			</template>
			<template v-if="slots['composer-header']" #composer-header>
				<slot name="composer-header" />
			</template>
			<template #composer-actions>
				<AssistantAtMentionPicker
					ref="mentionPicker"
					:model-value="mentions.menuOpen.value"
					:query="mentions.query.value"
					:project-id="props.subject.projectId"
					:artifacts="mentionArtifacts"
					:input-element="mentions.menuOpen.value ? panel?.getInputElement() : null"
					:reference="mentions.menuAnchor.value"
					:disabled="!mentions.canUseMentions.value"
					@update:model-value="mentions.handleMenuOpenChange"
					@select="mentions.handleSelect"
					@empty-search="mentions.handleEmptySearch"
				/>
			</template>
			<template #footer-start>
				<ApprovalModeSelector :thread-id="props.threadId" />
			</template>
			<template v-if="slots['composer-footer']" #composer-footer>
				<slot name="composer-footer" />
			</template>
		</AgentChatPanel>
		<div
			v-if="props.showArtifactsPanel"
			ref="artifactsPanelSlot"
			:class="$style.artifactsPanelSlot"
			data-test-id="instance-ai-embed-artifacts-panel"
		>
			<InstanceAiArtifactsPanel hide-artifacts />
		</div>
	</div>
</template>

<style lang="scss" module>
.thread {
	position: relative;
	display: flex;
	min-width: 0;
	min-height: 0;
}

.chat {
	flex: 1;
	min-width: 0;
}

/* Floats over the chat, as the narrow layout of the full Assistant view does. */
.artifactsPanelSlot {
	position: absolute;
	top: 0;
	right: 0;
	z-index: 4;
	display: flex;
	max-height: calc(100% - var(--spacing--sm));
	overflow: hidden;
	/* Keeps the transparent right padding of the panel off the chat scrollbar. */
	clip-path: inset(0 var(--spacing--2xs) 0 0);
}

/* Matches the conversation column width and `InstanceAiConversation` message list padding. */
.emptyState {
	width: 100%;
	max-width: var(--agent-chat-max-width, 800px);
	margin: 0 auto;
	padding: var(--spacing--sm) var(--spacing--lg);
}
</style>
