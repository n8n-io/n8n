<script lang="ts" setup>
import type { InstanceAiMessage } from '@n8n/api-types';
import type { RatingFeedback } from '@n8n/design-system';
import {
	N8nAttachmentGroup,
	N8nButton,
	N8nCallout,
	N8nChatActions,
	N8nChatMessage,
	N8nIcon,
	N8nIconButton,
	N8nText,
	N8nTooltip,
} from '@n8n/design-system';
import { useI18n } from '@n8n/i18n';
import { computed, ref } from 'vue';
import { useAssistantTopUpEligibility } from '@n8n/stores/composables/useAssistantTopUpEligibility';
import { usePageRedirectionHelper } from '@/app/composables/usePageRedirectionHelper';
import { useInstanceAiStore, useThread } from '../instanceAi.store';
import AgentActivityTree from './AgentActivityTree.vue';
import AnsweredQuestions from './AnsweredQuestions.vue';
import { toAnsweredQuestionsToolCall } from '@/features/ai/instanceAi/assistantAgent/assistantAnsweredQuestions';
import AttachmentPreview from './AttachmentPreview.vue';
import InstanceAiMarkdown from './InstanceAiMarkdown.vue';
import AiTypingIndicator from '../../shared/components/AiTypingIndicator.vue';
import { isAwaitingFirstOutput } from '../builderAgents';

const props = defineProps<{
	message: InstanceAiMessage;
}>();

const i18n = useI18n();
const store = useInstanceAiStore();
const thread = useThread();
const showDebugInfo = ref(false);

const isUser = computed(() => props.message.role === 'user');
const isStreaming = computed(() => props.message.isStreaming);
const showContent = computed(() => props.message.content.length > 0 || isStreaming.value);
const showTypingIndicator = computed(() => isAwaitingFirstOutput(props.message));

const runError = computed(() => {
	const tree = props.message.agentTree;
	if (!tree || tree.status !== 'error' || !tree.error) return null;
	return tree.error;
});

const errorDetails = computed(() => {
	const tree = props.message.agentTree;
	if (!tree || tree.status !== 'error') return null;
	return tree.errorDetails ?? null;
});

const hasProviderError = computed(() => !!errorDetails.value?.provider);

/** The run failed because the user ran out of AI credits — show a tailored state. */
const isQuotaExhausted = computed(() => errorDetails.value?.code === 'quota_exhausted');

/** The model reply stopped after the provider accepted the request. Not a problem with the prompt. */
const isResponseInterrupted = computed(() => errorDetails.value?.code === 'response_interrupted');

const { goToUpgrade } = usePageRedirectionHelper();
const { isEligible: isTopUpEligible } = useAssistantTopUpEligibility();

const outOfCreditsCtaKey = computed(() =>
	isTopUpEligible.value
		? 'aiAssistant.builder.settings.getMoreCredits'
		: 'instanceAi.error.outOfCredits.upgrade',
);

/** A run the user (or a timeout/shutdown) stopped before it completed. */
const runCancelled = computed(() => props.message.agentTree?.status === 'cancelled');

/** Attribute the stop to its cause; falls back to the generic label when unknown. */
const cancelledLabel = computed(() => {
	switch (props.message.agentTree?.cancellationReason) {
		case 'user':
			return i18n.baseText('instanceAi.agentTree.stoppedByUser');
		case 'timeout':
			return i18n.baseText('instanceAi.agentTree.timedOut');
		default:
			return i18n.baseText('instanceAi.agentTree.cancelled');
	}
});

const errorTitle = computed(() => {
	if (isResponseInterrupted.value) {
		return i18n.baseText('instanceAi.error.responseInterrupted.title');
	}
	if (hasProviderError.value) {
		return `${errorDetails.value!.provider} ${i18n.baseText('instanceAi.agentTree.error')}`;
	}
	return runError.value ?? i18n.baseText('instanceAi.error.title');
});

const errorDescription = computed(() => {
	if (isResponseInterrupted.value) {
		return i18n.baseText('instanceAi.error.responseInterrupted.description');
	}
	return hasProviderError.value ? runError.value : null;
});

const formattedTechnicalDetails = computed(() => {
	const details = errorDetails.value;
	if (!details?.technicalDetails) return null;
	try {
		return JSON.stringify(JSON.parse(details.technicalDetails), null, 2);
	} catch {
		return details.technicalDetails;
	}
});

const attachments = computed(() =>
	(props.message.attachments ?? [])
		// The composer does not show a new agent, so the sent message does not show it either.
		.filter((attachment) => attachment.type !== 'agent' || !attachment.pending)
		.map((attachment) => {
			if (attachment.type !== 'agent') return attachment;
			const name = thread.producedArtifacts.get(attachment.id)?.name;
			return name && name !== attachment.name ? { ...attachment, name } : attachment;
		}),
);

const resourceAttachments = computed(() =>
	attachments.value.filter((item) => item.type !== 'file'),
);
const fileAttachments = computed(() => attachments.value.filter((item) => item.type === 'file'));

/**
 * Answered questions that end the timeline, like the onboarding card that the host answers with
 * no model turn. They render below the actions, so copy and read aloud stay under the assistant
 * text and not under the user's answer.
 */
const trailingAnswer = computed(() => {
	const tree = props.message.agentTree;
	// A live run appends after the answer. Only a settled message ends on it.
	if (!tree || tree.status === 'active') return undefined;
	const last = tree.timeline.at(-1);
	if (last?.type !== 'tool-call') return undefined;
	const toolCall = tree.toolCalls.find((tc) => tc.toolCallId === last.toolCallId);
	return toolCall?.confirmation?.inputType === 'questions' && !toolCall.isLoading
		? toolCall
		: undefined;
});

const activityTree = computed(() => {
	const tree = props.message.agentTree;
	if (!tree || !trailingAnswer.value) return tree;
	return { ...tree, timeline: tree.timeline.slice(0, -1) };
});

/** Transient status message from the backend (e.g. "Recalling conversation..."). */
const statusMessage = computed(() => {
	if (!isStreaming.value || !props.message.agentTree) return '';
	return props.message.agentTree.statusMessage ?? '';
});

// --- Feedback ---
const responseId = computed(() => props.message.messageGroupId ?? props.message.id);

const isRateable = computed(
	() =>
		!isUser.value &&
		thread.rateableResponseId === responseId.value &&
		!(responseId.value in thread.feedbackByResponseId),
);

const hasSettledText = computed(function hasSettledAssistantText() {
	return !isUser.value && !isStreaming.value && props.message.content.trim().length > 0;
});

const hasMessageActions = computed(function hasAvailableMessageActions() {
	return hasSettledText.value || isRateable.value || (store.debugMode && !isUser.value);
});
const debugActionLabel = computed(function getDebugActionLabel() {
	return i18n.baseText(
		showDebugInfo.value
			? 'instanceAi.message.actions.hideDebugInfo'
			: 'instanceAi.message.actions.showDebugInfo',
	);
});

function toggleDebugInfo() {
	showDebugInfo.value = !showDebugInfo.value;
}

function onFeedback(payload: RatingFeedback) {
	thread.submitFeedback(responseId.value, payload);
}

function formatJson(value: unknown): string {
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}
</script>

<template>
	<N8nChatMessage
		:role="props.message.role"
		:data-test-id="isUser ? 'instance-ai-user-message' : 'instance-ai-assistant-message'"
	>
		<!-- User message -->
		<template v-if="isUser">
			{{ props.message.content }}
			<div
				v-if="attachments.length > 0"
				:class="[
					$style.userAttachments,
					{ [$style.userAttachmentsAfterText]: props.message.content },
				]"
			>
				<AttachmentPreview
					v-for="(attachment, index) in resourceAttachments"
					:key="index"
					:attachment="attachment"
					:is-removable="false"
				/>
				<N8nAttachmentGroup v-if="fileAttachments.length > 0" :class="$style.fileAttachments">
					<AttachmentPreview
						v-for="(attachment, index) in fileAttachments"
						:key="index"
						:attachment="attachment"
						:is-removable="false"
					/>
				</N8nAttachmentGroup>
			</div>
		</template>

		<!-- Assistant message -->
		<template v-else>
			<!-- Agent activity tree (handles reasoning, tool calls, sub-agents) -->
			<AgentActivityTree
				v-if="activityTree"
				:agent-node="activityTree"
				:message-id="props.message.id"
				:run-id="props.message.runId"
			/>

			<!-- Out-of-credits (quota exhausted): tailored state, hides raw provider/status noise -->
			<N8nCallout v-if="isQuotaExhausted" theme="warning" data-test-id="instance-ai-out-of-credits">
				{{ i18n.baseText('instanceAi.error.outOfCredits.title') }}
				<template #trailingContent>
					<N8nButton
						variant="outline"
						size="xsmall"
						data-test-id="instance-ai-out-of-credits-upgrade"
						@click="goToUpgrade('instance-ai', 'upgrade-instance-ai')"
					>
						{{ i18n.baseText(outOfCreditsCtaKey) }}
					</N8nButton>
				</template>
			</N8nCallout>

			<!-- Run-level error -->
			<N8nCallout v-else-if="runError" theme="danger">
				<div :class="$style.runLevelError">
					<N8nText bold tag="div">{{ errorTitle }}</N8nText>
					<N8nText v-if="errorDescription" tag="div">{{ errorDescription }}</N8nText>
					<details v-if="formattedTechnicalDetails">
						<summary :class="$style.errorDetailsSummary">
							{{ i18n.baseText('instanceAi.error.technicalDetails') }}
						</summary>
						<pre :class="$style.runLevelErrorDetails">{{ formattedTechnicalDetails }}</pre>
					</details>
				</div>

				<template v-if="errorDetails?.statusCode" #trailingContent>
					{{ errorDetails.statusCode }}
				</template>
			</N8nCallout>

			<!-- Text content (shown when no agentTree, or streaming dots) -->

			<InstanceAiMarkdown
				v-if="showContent && !props.message.agentTree && props.message.content"
				:content="props.message.content"
			/>

			<!-- Status indicator while preparing context -->
			<div v-if="statusMessage && !props.message.content" :class="$style.statusIndicator">
				<span :class="$style.statusDot" />
				<span>{{ statusMessage }}</span>
			</div>

			<AiTypingIndicator v-else-if="showTypingIndicator" :class="$style.typingIndicator" />

			<!-- Run stopped indicator (survives reload via the persisted cancelled status) -->
			<div
				v-if="runCancelled"
				:class="$style.cancelledIndicator"
				data-test-id="instance-ai-run-cancelled"
			>
				<N8nIcon icon="circle-x" size="small" />
				<span>{{ cancelledLabel }}</span>
			</div>

			<pre v-if="showDebugInfo" :class="$style.debugJson">{{ formatJson(props.message) }}</pre>
		</template>

		<template v-if="hasMessageActions" #actions>
			<N8nChatActions
				:content="props.message.content"
				:show-copy="hasSettledText"
				copy-test-id="instance-ai-message-copy"
				:show-rating="isRateable"
				:on-rating="onFeedback"
				:show-read-aloud="hasSettledText"
				read-aloud-test-id="instance-ai-message-read-aloud"
			>
				<N8nTooltip v-if="store.debugMode" placement="bottom" :content="debugActionLabel">
					<N8nIconButton
						icon="code"
						variant="ghost"
						size="small"
						icon-size="medium"
						data-test-id="instance-ai-message-debug"
						:aria-label="debugActionLabel"
						:aria-pressed="showDebugInfo"
						@click="toggleDebugInfo"
					/>
				</N8nTooltip>
			</N8nChatActions>
		</template>

		<template v-if="trailingAnswer" #after-actions>
			<AnsweredQuestions :tool-call="toAnsweredQuestionsToolCall(trailingAnswer)" />
		</template>
	</N8nChatMessage>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion';

.fileAttachments {
	min-width: 0;
	width: 100%;
}

.userAttachmentsAfterText {
	margin-top: var(--spacing--2xs);
}

.userAttachments {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--2xs);
}

.statusIndicator {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
	padding: var(--spacing--4xs) 0;
	animation: status-fade-in 0.2s ease;
}

.cancelledIndicator {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
}

.statusDot {
	--animation--opacity-pulse--duration: 1.5s;
	--animation--opacity-pulse--opacity-end: 0.3;

	width: 6px;
	height: 6px;
	border-radius: 50%;
	background: var(--color--primary);
	@include motion.opacity-pulse;
}

@keyframes status-fade-in {
	from {
		opacity: 0;
	}
	to {
		opacity: 1;
	}
}

.typingIndicator {
	margin-top: var(--spacing--xs);
}

.runLevelError {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
}

.runLevelErrorDetails {
	margin-top: var(--spacing--4xs);
	padding: var(--spacing--2xs);
	font-family: monospace;
	font-size: var(--font-size--3xs);
	line-height: var(--line-height--xl);
	white-space: pre-wrap;
	word-break: break-word;
	max-height: 200px;
	overflow-y: auto;
}

.errorDetailsSummary {
	cursor: pointer;
	user-select: none;
	opacity: 0.7;

	&:hover {
		opacity: 1;
	}
}

.debugJson {
	margin-top: var(--spacing--2xs);
	padding: var(--spacing--xs);
	background: var(--color--foreground--tint-2);
	border-radius: var(--radius);
	font-family: monospace;
	font-size: var(--font-size--3xs);
	line-height: var(--line-height--xl);
	white-space: pre-wrap;
	word-break: break-word;
	max-height: 300px;
	overflow-y: auto;
	color: var(--color--text--tint-1);
}
</style>
