<script setup lang="ts">
import { Comment, Fragment, computed, inject, isVNode, ref, watch } from 'vue';
import {
	N8nButton,
	N8nCallout,
	N8nChatMessage,
	N8nIcon,
	N8nIconButton,
	N8nLink,
	N8nSpinner,
	N8nText,
} from '@n8n/design-system';
import {
	APPROVAL_TOOL_NAME,
	N8N_CHAT_ACTION_TOOL_NAME,
	type GuardrailCheckFailure,
} from '@n8n/api-types';
import { isAwaitingCard } from '@/features/ai/shared/agentsChat/n8nChatInteraction';
import { useI18n } from '@n8n/i18n';
import { useSessionStorage } from '@vueuse/core';
import uniqBy from 'lodash/uniqBy';
import { TIME } from '@/app/constants/durations';
import type { RouteLocationRaw } from 'vue-router';
import {
	DISPLAY_GROUP_KIND,
	buildDisplayGroups,
	isAssistantGroup,
	type DisplayGroup,
	type TurnDisplayGroup,
} from '@/features/ai/shared/agentsChat/displayGroups';
import {
	getMessageInteractives,
	isRecord,
	isStoppedMessage,
} from '@/features/ai/shared/agentsChat/messageMappers';
import {
	AGENTS_CHAT_INTERACTION_EXTENSIONS,
	appendHostEventSources,
	findHostEventRenderer,
	findToolFooterRenderer,
	findToolResultRenderer,
	getHostEventItems,
	type AgentsChatHostEventItems,
	type AgentsChatToolResultRenderer,
} from '@/features/ai/shared/agentsChat/interactionRegistry';
import { getMessageThinkingSegments } from '@/features/ai/shared/agentsChat/thinking';
import {
	getTurnLayout,
	getTurnTimes,
	hasOrderedTrace,
	type AgentTurnLayout,
} from '@/features/ai/shared/agentsChat/turnParts';
import { elapsedSec } from '@/features/ai/shared/elapsedSec';
import type {
	AgentsChatHostEvent,
	ChatMessage,
	InteractivePayload,
	ToolCall,
} from '@/features/ai/shared/agentsChat/types';
import AgentChatMemoryUsed from './AgentChatMemoryUsed.vue';
import AgentChatBackgroundJobSignal from './AgentChatBackgroundJobSignal.vue';
import AgentChatHostEvents from './AgentChatHostEvents.vue';
import AgentChatMessageActions from './AgentChatMessageActions.vue';
import AgentChatMessageAttachments from './AgentChatMessageAttachments.vue';
import AgentChatActivity from './AgentChatActivity.vue';
import AgentChatUserMessageText from './AgentChatUserMessageText.vue';
import AgentChatRetryError from './AgentChatRetryError.vue';
import AgentMarkdownChunk from './AgentMarkdownChunk.vue';
import AgentChatTaskSummary from './AgentChatTaskSummary.vue';
import AiTypingIndicator from '@/features/ai/shared/components/AiTypingIndicator.vue';
import AgentBudgetNoticeCard from './AgentBudgetNoticeCard.vue';
import AgentChatGuardrailReviewFailedCallout from './AgentChatGuardrailReviewFailedCallout.vue';
import AgentChatGuardrailStopCallout from './AgentChatGuardrailStopCallout.vue';
import InteractiveCard from './interactive/InteractiveCard.vue';
import type { AgentFixWithAssistantFailure, AgentSendToAssistantEvent } from '../types';
import { looksLikeAgentChangeRequest } from '../utils/agent-change-request';
import { buildAgentPlanDisplayGroups, getTaskSummaryGroupIds } from '../utils/agent-plan';
import { isRetryableChatError } from '../utils/errors';
import {
	guardrailCheckFailureText,
	parseGuardrailCheckFailure,
	parseModelGuardrailStop,
	type ModelGuardrailStop,
} from '../utils/guardrail-stop';
import { isSameLocalDay, useChatDividerTimestamp } from '../utils/relative-time';
import {
	CHAT_MESSAGE_ROLE,
	CHAT_MESSAGE_STATUS,
	HOST_EVENT_PLACEMENT,
	TOOL_CALL_STATE,
} from '../constants';

import { AGENT_BUILDER_STANDALONE_KEY } from './agentBuilderInjectionKeys';

const standaloneBuilder = inject(AGENT_BUILDER_STANDALONE_KEY, false);

const props = defineProps<{
	messages: ChatMessage[];
	imagesOnly?: boolean;
	messagingState: 'idle' | 'waitingFirstChunk' | 'receiving' | 'checkingInput' | 'checkingOutput';
	projectId?: string;
	agentId?: string;
	sessionId?: string;
	canSendToAssistant?: boolean;
	dismissedFixToolCallIds?: string[];
	canIncreaseBudget?: boolean;
	budgetIncreasePending?: boolean;
	retryMessageId?: string;
	retryDisabled?: boolean;
	taskTraceRoute?: RouteLocationRaw;
	preparingSummary?: boolean;
	/** The results were not summarized in time. */
	summaryMissing?: boolean;
	/** An older page is loading. */
	loadingOlderMessages?: boolean;
	/** The last older page failed to load. */
	loadOlderMessagesFailed?: boolean;
	/**
	 * Set when the `reply-end` slot gets content. The slot then stays under the
	 * reply that was the latest at that moment, so later messages do not move it.
	 * A different key moves it to the latest reply.
	 */
	replyEndKey?: string;
	/** Replaces the generic "Thinking" of the thinking blocks. The Assistant sets it. */
	thinkingLabel?: string;
	/** Replaces the generic "Session stopped" of a stopped turn. The Assistant sets it. */
	stoppedLabel?: string;
	/** The chat runs in test mode. */
	testRun?: boolean;
	/** The open card that the panel shows in place of the composer. */
	dockedToolCallId?: string;
}>();

const emit = defineEmits<{
	openBuild: [];
	retry: [messageId: string];
	/** `onAccepted` comes from the card and runs once the server accepts the answer. */
	resume: [
		payload: { runId: string; toolCallId: string; resumeData: unknown },
		onAccepted?: () => void,
	];
	sendToAssistant: [event?: AgentSendToAssistantEvent];
	'increase-budget': [payload: { field: 'monthlyBudgetUsd' | 'sessionCostCapUsd'; amount: number }];
	/** The user asks to load the older page again after a failure. */
	'retry-load-older': [];
}>();

const slots = defineSlots<{
	/** Temporary status at the end of the transcript. */
	status?: () => unknown;
	/**
	 * Content at the end of the last assistant reply, above its actions. The
	 * hidden actions keep their space, so this sits closer to the reply than `status`.
	 * Set `replyEndKey` to keep it under that reply when the chat continues.
	 */
	'reply-end'?: () => unknown;
	/** Host actions for a finished agent reply, next to the default copy action. */
	'message-actions'?: (props: { message: ChatMessage; executionId?: string }) => unknown;
	/**
	 * Content rendered directly below an assistant reply that executed tool calls (for example held actions).
	 * `complete` is false while the reply can still get more tool calls.
	 */
	'after-reply'?: (props: { groupId: string; toolCalls: ToolCall[]; complete: boolean }) => unknown;
	/**
	 * The `references` of a user message, for example mentioned workflows. They
	 * show before the files of the message, in the same group.
	 */
	'user-message-references'?: (props: { message: ChatMessage }) => unknown;
}>();

function showsReferences(message: ChatMessage): boolean {
	return (
		message.role === CHAT_MESSAGE_ROLE.USER &&
		!!message.references?.length &&
		!!slots['user-message-references']
	);
}

const i18n = useI18n();
const modelCheckLabel = computed(() =>
	i18n.baseText(
		props.messagingState === 'checkingInput'
			? 'agents.chat.guardrails.checkingInput'
			: 'agents.chat.guardrails.checkingOutput',
	),
);
const canSendToAssistant = computed(() =>
	Boolean(props.canSendToAssistant && props.agentId && props.sessionId),
);

function onFixWithAssistant(group: DisplayGroup, failures: AgentFixWithAssistantFailure[]) {
	if (group.kind === DISPLAY_GROUP_KIND.BACKGROUND_JOB_SIGNAL) return;
	const executionId =
		group.kind === DISPLAY_GROUP_KIND.TOOL_RUN ? group.executionId : group.message.executionId;
	if (!executionId || failures.length === 0) return;
	emit('sendToAssistant', { executionId, failures });
}

function onInteractiveSubmit(
	payload: InteractivePayload,
	resumeData: unknown,
	onAccepted?: () => void,
) {
	// Cards without a runId are disabled at the card level (see InteractiveCard).
	// This guard is a defensive belt-and-braces for the type narrowing.
	if (!payload.runId) return;
	const resume = { runId: payload.runId, toolCallId: payload.toolCallId, resumeData };
	emit('resume', resume, onAccepted);
}

function isIntegrationActionSuspend(value: unknown): value is { type: 'integration_action' } {
	return isRecord(value) && value.type === 'integration_action';
}

/**
 * Returns a display name for the external platform a tool call is waiting on,
 * or `undefined` when the tool call either isn't suspended or renders its own
 * interactive card. n8n_chat_action carries the integration_action sidecar
 * but is excluded explicitly because it renders its own interactive card in
 * the chat.
 */
function externalWaitPlatform(tc: ToolCall): string | undefined {
	if (tc.state !== TOOL_CALL_STATE.SUSPENDED) return undefined;
	if (tc.tool === N8N_CHAT_ACTION_TOOL_NAME) return undefined;
	if (!isIntegrationActionSuspend(tc.suspendPayload)) return undefined;
	const base = tc.tool.replace(/_action$/, '').replace(/_\d+$/, '');
	return base.charAt(0).toUpperCase() + base.slice(1);
}

/**
 * Tool approvals and docked cards replace the composer. Answered chat cards
 * collapse into their tool-step summary. Display-only cards remain in the
 * conversation.
 */
function shouldRenderInteractive(payload: InteractivePayload): boolean {
	if (payload.toolName === APPROVAL_TOOL_NAME) return false;
	if (payload.toolCallId === props.dockedToolCallId) return false;
	if (!payload.resolvedAt) return !!payload.runId;
	return payload.toolName === N8N_CHAT_ACTION_TOOL_NAME && !isAwaitingCard(payload.input.card);
}

function getRenderableInteractives(message: ChatMessage): InteractivePayload[] {
	return getMessageInteractives(message).filter(shouldRenderInteractive);
}

type MessageRenderItem =
	| { type: 'text'; key: string; text: string }
	| { type: 'interactive'; key: string; payload: InteractivePayload };

/** The render items of a message. Narration text shows in the trace, so it is left out here. */
function getMessageRenderItems(message: ChatMessage, groupId: string): MessageRenderItem[] {
	const renderableInteractives = getRenderableInteractives(message);
	const responseParts = new Set(
		(getGroupTurn(groupId)?.response ?? []).flatMap((part) =>
			part.messageId === message.id && part.partIndex !== undefined ? [part.partIndex] : [],
		),
	);
	const ordered = hasOrderedTrace(message);
	const renderableByToolCallId = new Map(
		renderableInteractives.map((payload) => [payload.toolCallId, payload]),
	);

	if (!message.renderParts?.length) {
		return [
			...(message.content ? [{ type: 'text' as const, key: 'text', text: message.content }] : []),
			...renderableInteractives.map((payload) => ({
				type: 'interactive' as const,
				key: `interactive-${payload.toolCallId}`,
				payload,
			})),
		];
	}

	const items: MessageRenderItem[] = [];
	const renderedInteractiveIds = new Set<string>();
	for (const [index, part] of message.renderParts.entries()) {
		if (part.type === 'text') {
			if (part.text && (!ordered || responseParts.has(index))) {
				items.push({ type: 'text', key: `text-${index}`, text: part.text });
			}
			continue;
		}
		if (part.type !== 'interactive') continue;

		const payload = renderableByToolCallId.get(part.toolCallId);
		if (!payload) continue;
		renderedInteractiveIds.add(payload.toolCallId);
		items.push({ type: 'interactive', key: `interactive-${payload.toolCallId}`, payload });
	}

	for (const payload of renderableInteractives) {
		if (renderedInteractiveIds.has(payload.toolCallId)) continue;
		items.push({ type: 'interactive', key: `interactive-${payload.toolCallId}`, payload });
	}

	return items;
}

const interactionExtensions = inject(AGENTS_CHAT_INTERACTION_EXTENSIONS, undefined);

/** Events on earlier steps stay live while their ordered run is still in progress. */
const liveToolRunMessageIds = computed(() => {
	const ids = new Set<string>();
	const groups = buildDisplayGroups(props.messages, { orderedRuns: true });
	const receivingGroup = props.messagingState === 'receiving' ? groups.at(-1) : undefined;
	for (const group of groups) {
		if (
			group.kind === DISPLAY_GROUP_KIND.TOOL_RUN &&
			(group.active || group.awaitingInput || group === receivingGroup)
		) {
			for (const message of group.messages) ids.add(message.id);
		}
	}
	return ids;
});

/** True when the bubble of `message` shows something besides host events. */
function hasBubbleContent(message: ChatMessage): boolean {
	return !!(
		message.stopReport ||
		message.content.trim() ||
		message.renderParts?.length ||
		message.toolCalls?.length ||
		message.thinkingSegments?.length ||
		message.thinking ||
		message.interactive ||
		message.interactives?.length ||
		message.attachments?.length ||
		message.budgetNotices?.length ||
		message.guardrailNotices?.length ||
		message.guardrailStopCode
	);
}

/**
 * Keeps only the host events that an extension renders: on assistant messages,
 * and `transient` events only while the turn runs or waits for the user. A
 * message that then shows nothing is dropped, so no empty bubble shows. A
 * streaming message stays for the typing indicator.
 */
const visibleMessages = computed(() => {
	if (!props.messages.some((message) => message.hostEvents?.length)) return props.messages;

	const extensions = interactionExtensions?.value ?? [];

	return props.messages.flatMap((message) => {
		if (!message.hostEvents?.length) return [message];

		const hostEvents =
			message.role === CHAT_MESSAGE_ROLE.ASSISTANT
				? message.hostEvents.filter((event) => {
						if (parseGuardrailCheckFailure(event)) return true;
						const renderer = findHostEventRenderer(event, extensions);
						if (!renderer) return false;
						return (
							renderer.placement !== HOST_EVENT_PLACEMENT.TRANSIENT ||
							isMessageLive(message) ||
							liveToolRunMessageIds.value.has(message.id)
						);
					})
				: [];

		if (hostEvents.length === message.hostEvents.length) return [message];

		const keep =
			hostEvents.length > 0 ||
			hasBubbleContent(message) ||
			!!message.backgroundJobSignal ||
			!!message.stopReport ||
			message.status === CHAT_MESSAGE_STATUS.STREAMING;

		return keep ? [{ ...message, hostEvents: hostEvents.length ? hostEvents : undefined }] : [];
	});
});

const displayGroups = computed(() =>
	buildAgentPlanDisplayGroups(visibleMessages.value, { orderedRuns: true }),
);

const lastAssistantGroupId = computed(
	() =>
		displayGroups.value.findLast(
			(group) =>
				group.kind === DISPLAY_GROUP_KIND.TOOL_RUN ||
				group.kind === DISPLAY_GROUP_KIND.BACKGROUND_JOB_SIGNAL ||
				(group.kind === DISPLAY_GROUP_KIND.MESSAGE &&
					group.message.role === CHAT_MESSAGE_ROLE.ASSISTANT),
		)?.id,
);
const anchoredReplyEndGroupId = ref<string>();
watch(
	[() => props.replyEndKey, lastAssistantGroupId],
	([key, lastId], [previousKey]) => {
		const anchoredId = anchoredReplyEndGroupId.value;
		// A history reload gives the anchored reply a new id. Anchor to it again.
		const anchorLeft = !displayGroups.value.some((group) => group.id === anchoredId);
		if (key === undefined) {
			anchoredReplyEndGroupId.value = undefined;
		} else if (key !== previousKey || anchorLeft) {
			anchoredReplyEndGroupId.value = lastId;
		}
	},
	{ immediate: true },
);
const replyEndGroupId = computed(() => {
	const anchoredId = anchoredReplyEndGroupId.value;
	// The anchored reply can leave the list, for example when the history reloads.
	if (anchoredId && displayGroups.value.some((group) => group.id === anchoredId)) return anchoredId;
	return lastAssistantGroupId.value;
});
const taskSummaryGroupIds = computed(() =>
	getTaskSummaryGroupIds(visibleMessages.value, displayGroups.value),
);
const tailSummaryId = computed(() => {
	const last = displayGroups.value.at(-1);

	return last && taskSummaryGroupIds.value.has(last.id) ? last.id : undefined;
});

interface GroupToolCalls {
	/** Calls that render as default tool steps. */
	steps: ToolCall[];
	/** Finished calls that a host extension renders after the steps: in place of a step, or as a footer. */
	hostResults: Array<{ key: string; toolCall: ToolCall; renderer: AgentsChatToolResultRenderer }>;
}

const NO_GROUP_TOOL_CALLS: GroupToolCalls = { steps: [], hostResults: [] };

/**
 * The tool calls of each group, split into default steps and host results.
 * History can hold the same `toolCallId` twice (suspended, then resolved), so
 * each group checks its own copy of the call.
 */
const toolCallsByGroupId = computed(() => {
	const extensions = interactionExtensions?.value ?? [];
	const byGroupId = new Map<string, GroupToolCalls>();
	for (const group of displayGroups.value) {
		if (group.kind === DISPLAY_GROUP_KIND.BACKGROUND_JOB_SIGNAL) continue;
		const toolCalls =
			group.kind === DISPLAY_GROUP_KIND.TOOL_RUN
				? group.toolCalls
				: (group.message.toolCalls ?? []);
		const split: GroupToolCalls = { steps: [], hostResults: [] };
		for (const toolCall of toolCalls) {
			const renderer =
				extensions.length > 0 ? findToolResultRenderer(toolCall, extensions) : undefined;
			const { toolCallId } = toolCall;
			if (renderer) split.hostResults.push({ key: `result-${toolCallId}`, toolCall, renderer });
			else split.steps.push(toolCall);
			const footer =
				extensions.length > 0 ? findToolFooterRenderer(toolCall, extensions) : undefined;
			if (footer)
				split.hostResults.push({ key: `footer-${toolCallId}`, toolCall, renderer: footer });
		}
		byGroupId.set(group.id, split);
	}
	return byGroupId;
});

function getGroupToolCalls(groupId: string): GroupToolCalls {
	return toolCallsByGroupId.value.get(groupId) ?? NO_GROUP_TOOL_CALLS;
}

const retryErrorMessageId = computed(() => {
	const message = props.messages.at(-1);
	return props.retryMessageId && isRetryableChatError(message) ? message?.id : undefined;
});

const EMPTY_HOST_EVENT_ITEMS: AgentsChatHostEventItems = {
	start: [],
	end: [],
	thinking: [],
	toolCalls: new Map(),
};

/** The calls that a group shows as tool steps, for host events that show next to their call. */
function getStepToolCallIds(groupId: string): Set<string> {
	return new Set(getGroupToolCalls(groupId).steps.map((toolCall) => toolCall.toolCallId));
}

/**
 * Host event components of each assistant group. `transient` events show only
 * before text. `thinking` events need the thinking block of the group.
 * `tool-call` events need the tool step of their call.
 */
const hostEventItems = computed(() => {
	const itemsByGroupId = new Map<string, AgentsChatHostEventItems>();
	const extensions = interactionExtensions?.value ?? [];
	for (const group of displayGroups.value) {
		switch (group.kind) {
			case DISPLAY_GROUP_KIND.TOOL_RUN: {
				if (!group.hostEvents) break;
				itemsByGroupId.set(
					group.id,
					getHostEventItems(group.hostEvents, extensions, {
						// Narration stays the final message while later tool-only steps run.
						showTransient: !getVisibleTurnText(group.id).trim(),
						stepToolCallIds: getStepToolCallIds(group.id),
					}),
				);
				break;
			}
			case DISPLAY_GROUP_KIND.MESSAGE: {
				const { message } = group;
				if (!message.hostEvents) break;
				const sources = appendHostEventSources([], message);
				itemsByGroupId.set(
					group.id,
					getHostEventItems(sources, extensions, {
						showTransient: !message.content.trim(),
						stepToolCallIds: getStepToolCallIds(group.id),
					}),
				);
				break;
			}
			case DISPLAY_GROUP_KIND.BACKGROUND_JOB_SIGNAL:
				// Signal groups have no host events.
				break;
			default: {
				// A new group kind fails the type check here. Add a case for it.
				const unhandled: never = group;
				if (import.meta.env.DEV) {
					console.warn('[AgentChatMessageList] Host events skip a display group kind', unhandled);
				}
			}
		}
	}
	return itemsByGroupId;
});

function getGroupHostEventItems(groupId: string): AgentsChatHostEventItems {
	return hostEventItems.value.get(groupId) ?? EMPTY_HOST_EVENT_ITEMS;
}

/** The guardrail checks of each assistant group that could not run in a test chat. */
const guardrailCheckFailures = computed(() => {
	const failuresByGroupId = new Map<string, GuardrailCheckFailure[]>();
	for (const group of displayGroups.value) {
		let events: AgentsChatHostEvent[] = [];
		if (group.kind === DISPLAY_GROUP_KIND.TOOL_RUN) {
			events = group.hostEvents?.map(({ event }) => event) ?? [];
		} else if (group.kind === DISPLAY_GROUP_KIND.MESSAGE) {
			events = group.message.hostEvents ?? [];
		}
		const failures = events.flatMap((event) => parseGuardrailCheckFailure(event) ?? []);
		if (failures.length > 0) failuresByGroupId.set(group.id, failures);
	}
	return failuresByGroupId;
});

/** An agent can try a stopped call again, so the same callout shows one time. */
function getShownGuardrailCheckFailures(groupId: string): GuardrailCheckFailure[] {
	return uniqBy(guardrailCheckFailures.value.get(groupId), (failure) =>
		guardrailCheckFailureText(failure, i18n),
	);
}

const streamingGroupId = computed(() =>
	props.messages.at(-1)?.status === CHAT_MESSAGE_STATUS.STREAMING
		? displayGroups.value.at(-1)?.id
		: undefined,
);

/** The last reply while its run is active. More tool calls can still arrive in it. */
const activeReplyGroupId = computed(() =>
	props.messagingState !== 'idle' || props.messages.at(-1)?.status === CHAT_MESSAGE_STATUS.STREAMING
		? displayGroups.value.at(-1)?.id
		: undefined,
);

const UNSETTLED_TOOL_CALL_STATES: ReadonlySet<string> = new Set([
	TOOL_CALL_STATE.PENDING,
	TOOL_CALL_STATE.RUNNING,
	TOOL_CALL_STATE.SUSPENDED,
]);

/** A reply is complete when its run has ended and each of its tool calls has settled. */
function isReplyComplete(groupId: string, toolCalls: readonly ToolCall[]): boolean {
	return (
		groupId !== activeReplyGroupId.value &&
		!toolCalls.some((toolCall) => UNSETTLED_TOOL_CALL_STATES.has(toolCall.state))
	);
}

const formatChatDividerTimestamp = useChatDividerTimestamp();

/**
 * Divider label by group id: the first user message gets no divider; any later
 * user message gets one when the gap since the previous user message exceeds an
 * hour or crosses a local calendar day. Messages without a `createdAt` (older
 * history) are skipped and never become the "previous" reference.
 */
const dividerLabels = computed(() => {
	const labels = new Map<string, string>();
	let previousUserCreatedAt: number | undefined;
	for (const group of displayGroups.value) {
		if (group.kind !== DISPLAY_GROUP_KIND.MESSAGE || group.message.role !== CHAT_MESSAGE_ROLE.USER)
			continue;
		const createdAt = group.message.createdAt;
		if (createdAt === undefined) continue;
		// A new local day always earns a divider, even inside the window: without
		// it a chat that crosses midnight files today's messages under a
		// "Yesterday at ..." heading.
		if (
			previousUserCreatedAt !== undefined &&
			(createdAt - previousUserCreatedAt > TIME.HOUR ||
				!isSameLocalDay(new Date(createdAt), new Date(previousUserCreatedAt)))
		) {
			labels.set(group.id, formatChatDividerTimestamp(createdAt));
		}
		previousUserCreatedAt = createdAt;
	}
	return labels;
});

/**
 * Dismissing the note silences it for the rest of this preview chat, so a user
 * who does not want the hand-off is not asked again on every request in the
 * conversation. A new chat asks again.
 */
const changeNoteDismissedKey = computed(function getChangeNoteDismissedKey() {
	return `N8N_AGENT_PREVIEW_CHANGE_NOTE_DISMISSED:${props.sessionId ?? ''}`;
});
const changeNoteDismissed = useSessionStorage(changeNoteDismissedKey, false);

/**
 * Newest user message that reads as a request to change the agent itself. Only
 * the newest one carries the hand-off note, so a chat full of such asks doesn't
 * repeat the same banner.
 */
const changeRequestGroupId = computed(() =>
	canSendToAssistant.value && !changeNoteDismissed.value
		? displayGroups.value.findLast(
				(group) =>
					group.kind === DISPLAY_GROUP_KIND.MESSAGE &&
					group.message.role === CHAT_MESSAGE_ROLE.USER &&
					looksLikeAgentChangeRequest(group.message.content),
			)?.id
		: undefined,
);

function onEditWithAssistant(changeRequest: string) {
	emit('sendToAssistant', { changeRequest });
}

function onBuildLink(edit: boolean, message: ChatMessage) {
	if (!standaloneBuilder || !canSendToAssistant.value) return;
	if (!edit) {
		emit('openBuild');
		return;
	}
	const index = props.messages.findIndex((entry) => entry.id === message.id);
	const request =
		index < 0
			? undefined
			: props.messages.slice(0, index).findLast((entry) => entry.role === CHAT_MESSAGE_ROLE.USER)
					?.content;
	emit('sendToAssistant', request ? { changeRequest: request } : undefined);
}

function isMessageLive(message: ChatMessage): boolean {
	return (
		message.status === CHAT_MESSAGE_STATUS.STREAMING ||
		message.status === CHAT_MESSAGE_STATUS.AWAITING_USER
	);
}

/** The control keeps the thinking of a run on its head group, live while the last group of the run is. */
function getThinkingLiveState(group: TurnDisplayGroup): {
	active: boolean;
	awaitingInput: boolean;
} {
	const tail = group.runTail ?? group;
	if (tail.kind === DISPLAY_GROUP_KIND.TOOL_RUN) {
		return { active: tail.active || tail.awaitingInput, awaitingInput: tail.awaitingInput };
	}
	return {
		active: isMessageLive(tail.message),
		awaitingInput: tail.message.status === CHAT_MESSAGE_STATUS.AWAITING_USER,
	};
}

function groupMessages(group: TurnDisplayGroup): ChatMessage[] {
	return group.kind === DISPLAY_GROUP_KIND.TOOL_RUN ? group.messages : [group.message];
}

interface GroupTurn extends AgentTurnLayout {
	/** The run is over and did not fail, so its steps collapse. */
	collapsed: boolean;
	workDurationSec?: number;
	promptsByCardId: Map<string, AgentTurnLayout['response']>;
	/** The text shown below the steps and cards. */
	responseText: string;
	/** All response text in order, also the prompts above cards. Narration is not included. */
	visibleText: string;
}

function isLiveGroup(group: TurnDisplayGroup): boolean {
	if (group.id === activeReplyGroupId.value) return true;
	return groupMessages(group).some((message) => message.status === CHAT_MESSAGE_STATUS.STREAMING);
}

/** The trace and the response of each assistant group, in the real order of the run. */
const turnsByGroupId = computed(() => {
	const turns = new Map<string, GroupTurn>();
	const groups = displayGroups.value;
	for (const [index, group] of groups.entries()) {
		if (!isAssistantGroup(group)) continue;
		const messages = groupMessages(group);
		const interactives =
			group.kind === DISPLAY_GROUP_KIND.TOOL_RUN
				? group.interactives
				: getMessageInteractives(group.message);
		const renderedCards = new Set(
			interactives.filter(shouldRenderInteractive).map(({ toolCallId }) => toolCallId),
		);
		const stops = new Set(
			interactives
				.filter((card) => renderedCards.has(card.toolCallId) || (!card.resolvedAt && card.runId))
				.map(({ toolCallId }) => toolCallId),
		);
		/** Host-rendered calls show outside the trace, so they are not work. */
		const layout = getTurnLayout(messages, getStepToolCallIds(group.id), stops);
		const promptsByCardId: GroupTurn['promptsByCardId'] = new Map();
		const responseText: string[] = [];
		for (const part of layout.response) {
			const cardId = part.beforeToolCallId;
			if (group.kind === DISPLAY_GROUP_KIND.TOOL_RUN && cardId && renderedCards.has(cardId)) {
				const prompts = promptsByCardId.get(cardId) ?? [];
				prompts.push(part);
				promptsByCardId.set(cardId, prompts);
			} else {
				responseText.push(part.text);
			}
		}
		const failed =
			messages.some(
				(message) => message.status === CHAT_MESSAGE_STATUS.ERROR || message.errorNotice,
			) || isFollowedByErrorNotice(group, groups[index + 1]);
		const times = getTurnTimes(messages);
		turns.set(group.id, {
			...layout,
			collapsed:
				!isLiveGroup(group) && !failed && layout.trace.some((part) => part.type !== 'text'),
			workDurationSec: elapsedSec(times.start, times.end),
			promptsByCardId,
			responseText: responseText.join('\n\n'),
			visibleText: layout.response.map((part) => part.text).join('\n\n'),
		});
	}
	return turns;
});

/**
 * A failed run shows its error notice as a separate group after the run. A
 * notice without an execution ID belongs to the run before it.
 */
function isFollowedByErrorNotice(group: TurnDisplayGroup, next: DisplayGroup | undefined): boolean {
	if (next?.kind !== DISPLAY_GROUP_KIND.MESSAGE || !next.message.errorNotice) return false;
	const executionId =
		group.kind === DISPLAY_GROUP_KIND.TOOL_RUN ? group.executionId : group.message.executionId;
	return next.message.executionId === undefined || next.message.executionId === executionId;
}

function getGroupTurn(groupId: string): GroupTurn | undefined {
	return turnsByGroupId.value.get(groupId);
}

function getVisibleTurnText(groupId: string): string {
	return getGroupTurn(groupId)?.visibleText ?? '';
}

/** The text below the steps: the response, else the text of the final message. */
function getGroupResponseText(group: Extract<DisplayGroup, { kind: 'toolRun' }>): string {
	return getGroupTurn(group.id)?.responseText ?? group.finalMessage?.content ?? '';
}

/** The step that streams now shows nothing yet: no text, no reasoning and no visible tool call. */
function isStreamingStepEmpty(group: Extract<DisplayGroup, { kind: 'toolRun' }>): boolean {
	/** Between steps nothing else moves, so the indicator shows until the next model output. **/
	/** Text from an earlier step must not hide the indicator, so only the latest step counts. **/
	const latestStep = group.messages.at(-1);
	return (
		!latestStep?.content &&
		!group.toolCalls.some((toolCall) => UNSETTLED_TOOL_CALL_STATES.has(toolCall.state)) &&
		!(latestStep && hasOpenReasoning(latestStep))
	);
}

/** Settled messages can keep segments without an end time, so only a streaming message counts. **/
function hasOpenReasoning(message: ChatMessage): boolean {
	return (
		message.status === CHAT_MESSAGE_STATUS.STREAMING &&
		getMessageThinkingSegments(message).some((segment) => segment.endTime === undefined)
	);
}

/** A step can settle before the next step starts, while the run still receives. **/
const typingGroupId = computed(() => {
	if (streamingGroupId.value) return streamingGroupId.value;
	const status = props.messages.at(-1)?.status;
	if (
		props.messagingState === 'receiving' &&
		status !== CHAT_MESSAGE_STATUS.ERROR &&
		status !== CHAT_MESSAGE_STATUS.AWAITING_USER
	) {
		return displayGroups.value.at(-1)?.id;
	}
	return undefined;
});

function getAssistantGroupContent(group: DisplayGroup): string {
	const turn = getGroupTurn(group.id);
	if (turn) return turn.visibleText;

	if (group.kind === DISPLAY_GROUP_KIND.BACKGROUND_JOB_SIGNAL) return '';
	if (group.kind === DISPLAY_GROUP_KIND.TOOL_RUN) {
		return group.finalMessage?.content ?? '';
	}

	return group.message.role === CHAT_MESSAGE_ROLE.ASSISTANT ? group.message.content : '';
}

/** The host actions, such as feedback, show also when the run has no response text. */
function shouldShowAssistantActions(
	groupId: string,
	message: ChatMessage | undefined,
	executionId: string | undefined,
): boolean {
	if (getAssistantRunContent(groupId)) return true;
	if (!message) return false;
	const nodes = slots['message-actions']?.({ message, executionId });
	return Array.isArray(nodes) && hasRenderedContent(nodes);
}

/** A slot with only `v-if` branches that are false returns comment nodes. */
function hasRenderedContent(nodes: unknown[]): boolean {
	return nodes.some((node) => {
		if (!isVNode(node) || node.type === Comment) return false;
		if (node.type === Fragment) {
			return Array.isArray(node.children) && hasRenderedContent(node.children);
		}
		return true;
	});
}

function getAssistantRunContent(groupId: string): string {
	const index = displayGroups.value.findIndex((group) => group.id === groupId);
	if (index === -1) return '';

	const lines: string[] = [];
	for (let i = index; i >= 0; i--) {
		const group = displayGroups.value[i];
		if (!isAssistantGroup(group)) break;

		const content = getAssistantGroupContent(group).trim();
		if (content) lines.unshift(content);
	}

	return lines.join('\n\n');
}

/** The refusal of a model guardrail. A check that could not run has its own callout. */
function modelGuardrailStop(
	groupId: string,
	code: string | undefined,
): ModelGuardrailStop | undefined {
	const checkFailed = guardrailCheckFailures.value
		.get(groupId)
		?.some(({ toolName, subAgent }) => !toolName && !subAgent);
	return code === undefined || checkFailed ? undefined : parseModelGuardrailStop(code);
}

function canIncreaseForNotice(notice: NonNullable<ChatMessage['budgetNotices']>[number]) {
	return (
		props.canIncreaseBudget && (notice.agentId === undefined || notice.agentId === props.agentId)
	);
}

interface RecallMemoryOutputEntry {
	id: string;
	content: string;
}

function getRecallMemoryEntries(output: unknown): RecallMemoryOutputEntry[] {
	if (!output || typeof output !== 'object') return [];
	if (!('entries' in output) || !Array.isArray(output.entries)) return [];

	const entries: RecallMemoryOutputEntry[] = [];

	for (const [index, entry] of output.entries.entries()) {
		if (!entry || typeof entry !== 'object') continue;
		if (!('content' in entry) || typeof entry.content !== 'string') continue;

		const id =
			'id' in entry && typeof entry.id === 'string'
				? entry.id
				: 'createdAt' in entry && typeof entry.createdAt === 'string'
					? entry.createdAt
					: `${entry.content}:${index}`;
		entries.push({ id, content: entry.content });
	}

	return entries;
}

interface MemoryUsed {
	id: string;
	keyMemory: string;
	evidence: string[];
}

function parseMemoryOutput(output: unknown): MemoryUsed[] {
	return getRecallMemoryEntries(output)
		.map((entry) => ({
			id: entry.id,
			keyMemory: entry.content.trim(),
			evidence: [],
		}))
		.filter((memory) => memory.keyMemory.length > 0);
}

function isCompletedAssistantGroup(group: DisplayGroup): boolean {
	if (group.kind === DISPLAY_GROUP_KIND.BACKGROUND_JOB_SIGNAL) return false;
	if (group.kind === DISPLAY_GROUP_KIND.TOOL_RUN) {
		// In an ordered run, the final message can be narration while later steps still run.
		return (
			!group.active &&
			!group.awaitingInput &&
			group.finalMessage !== undefined &&
			group.finalMessage.status !== CHAT_MESSAGE_STATUS.STREAMING &&
			group.finalMessage.status !== CHAT_MESSAGE_STATUS.AWAITING_USER
		);
	}

	return (
		group.message.role === CHAT_MESSAGE_ROLE.ASSISTANT &&
		group.message.status !== CHAT_MESSAGE_STATUS.STREAMING &&
		group.message.status !== CHAT_MESSAGE_STATUS.AWAITING_USER
	);
}

/** Keep actions on the full assistant run, not on each display group. */
function shouldShowAssistantFooter(groupId: string): boolean {
	const index = displayGroups.value.findIndex((group) => group.id === groupId);
	if (index === -1) return false;

	const group = displayGroups.value[index];
	if (!isAssistantGroup(group) || !isCompletedAssistantGroup(group)) return false;

	const nextGroup = displayGroups.value[index + 1];
	return !nextGroup || !isAssistantGroup(nextGroup);
}

function getMemoriesUsedInAssistantRun(groupId: string): MemoryUsed[] {
	const index = displayGroups.value.findIndex((group) => group.id === groupId);
	if (index === -1) return [];

	const memories: MemoryUsed[] = [];
	const memoryIds = new Set<string>();

	for (let i = index; i >= 0; i--) {
		const group = displayGroups.value[i];
		if (!isAssistantGroup(group)) break;

		const toolCalls =
			group.kind === DISPLAY_GROUP_KIND.TOOL_RUN
				? group.toolCalls
				: (group.message.toolCalls ?? []);
		for (let j = toolCalls.length - 1; j >= 0; j--) {
			const toolCall = toolCalls[j];
			if (toolCall.tool !== 'recall_memory') continue;

			const uniqueMemories = parseMemoryOutput(toolCall.output).filter((memory) => {
				if (memoryIds.has(memory.id)) return false;
				memoryIds.add(memory.id);
				return true;
			});
			memories.unshift(...uniqueMemories);
		}
	}

	return memories;
}

const openMemoryFooterGroupId = ref<string | null>(null);

function setMemoryFooterOpen(groupId: string, open: boolean): void {
	openMemoryFooterGroupId.value = open
		? groupId
		: openMemoryFooterGroupId.value === groupId
			? null
			: openMemoryFooterGroupId.value;
}
</script>

<template>
	<div :class="$style.messages">
		<!-- Takes no space, so the messages do not move when it shows or hides. -->
		<div
			v-if="loadingOlderMessages || loadOlderMessagesFailed"
			:class="$style.olderMessagesStatus"
			data-older-messages-status
		>
			<N8nSpinner v-if="loadingOlderMessages" data-testid="agent-chat-older-messages-loading" />
			<!-- A thread too short to scroll cannot leave the top, so it needs a button to try again. -->
			<div
				v-else
				:class="$style.olderMessagesError"
				role="alert"
				data-testid="agent-chat-older-messages-error"
			>
				<N8nText size="small" color="text-light">
					{{ i18n.baseText('agents.chat.loadOlder.error') }}
				</N8nText>
				<N8nButton variant="ghost" size="xsmall" @click="emit('retry-load-older')">
					{{ i18n.baseText('generic.retry') }}
				</N8nButton>
			</div>
		</div>
		<template v-for="group in displayGroups" :key="group.id">
			<div
				v-if="dividerLabels.has(group.id)"
				:class="$style.timestampDivider"
				data-testid="agent-chat-timestamp-divider"
			>
				<N8nText size="small" color="text-light">{{ dividerLabels.get(group.id) }}</N8nText>
			</div>
			<div
				v-if="group.kind === DISPLAY_GROUP_KIND.BACKGROUND_JOB_SIGNAL"
				:class="[$style.message, $style.assistant]"
			>
				<N8nChatMessage role="assistant">
					<AgentChatBackgroundJobSignal
						:class="$style.content"
						:signal="group.signal"
						:project-id="projectId"
						:agent-id="agentId"
					/>
					<slot v-if="group.id === replyEndGroupId" name="reply-end" />
				</N8nChatMessage>
			</div>
			<div
				v-else-if="group.kind === DISPLAY_GROUP_KIND.TOOL_RUN"
				:class="[$style.message, $style.assistant]"
			>
				<AgentChatMessageAttachments
					v-if="group.attachments.length && projectId && agentId"
					:attachments="group.attachments"
					:project-id="projectId"
					:agent-id="agentId"
				/>
				<N8nChatMessage role="assistant">
					<AgentChatHostEvents :items="getGroupHostEventItems(group.id).start" />
					<AgentChatActivity
						v-if="
							getGroupToolCalls(group.id).steps.length ||
							group.thinkingSegments.length ||
							getGroupHostEventItems(group.id).thinking.length ||
							getGroupTurn(group.id)?.trace.some((part) => part.type === 'text')
						"
						:tool-calls="getGroupToolCalls(group.id).steps"
						:parts="getGroupTurn(group.id)?.trace"
						:collapsed="getGroupTurn(group.id)?.collapsed"
						:work-duration-sec="getGroupTurn(group.id)?.workDurationSec"
						:thinking="{
							segments: group.thinkingSegments,
							...getThinkingLiveState(group),
							idleLabel: props.thinkingLabel,
							hostEvents: getGroupHostEventItems(group.id).thinking,
						}"
						:project-id="projectId"
						:agent-id="agentId"
						:can-fix-with-assistant="canSendToAssistant"
						:dismissed-tool-call-ids="dismissedFixToolCallIds"
						:execution-id="group.executionId"
						:host-events="getGroupHostEventItems(group.id).toolCalls"
						:guardrail-check-failures="guardrailCheckFailures.get(group.id)"
						:test-run="testRun"
						@fix-with-assistant="onFixWithAssistant(group, $event)"
					/>
					<div
						v-for="result in getGroupToolCalls(group.id).hostResults"
						:key="result.key"
						:class="$style.toolResult"
						data-testid="agent-chat-host-tool-result"
					>
						<component :is="result.renderer.component" :tool-call="result.toolCall" />
					</div>
					<template v-for="tc in group.toolCalls" :key="`wait-${tc.toolCallId}`">
						<N8nText
							v-if="externalWaitPlatform(tc)"
							size="small"
							color="text-light"
							data-testid="agent-chat-external-wait"
						>
							{{
								i18n.baseText('agents.chat.waitingExternal', {
									interpolate: { platform: externalWaitPlatform(tc)! },
								})
							}}
						</N8nText>
					</template>
					<div v-if="group.interactives.some(shouldRenderInteractive)" :class="$style.interactives">
						<template
							v-for="payload in group.interactives.filter(shouldRenderInteractive)"
							:key="payload.toolCallId"
						>
							<AgentMarkdownChunk
								v-for="part in getGroupTurn(group.id)?.promptsByCardId.get(payload.toolCallId)"
								:key="part.key"
								:source="part.text"
								:can-open-build="standaloneBuilder && canSendToAssistant"
								@open-build="onBuildLink($event, group.finalMessage ?? group.messages[0])"
							/>
							<InteractiveCard
								:payload="payload"
								@submit="
									(resumeData, onAccepted) => onInteractiveSubmit(payload, resumeData, onAccepted)
								"
							/>
						</template>
					</div>
					<AgentChatTaskSummary
						v-if="taskSummaryGroupIds.has(group.id)"
						:content="getGroupResponseText(group)"
						:preparing="group.active || (!!preparingSummary && group.id === tailSummaryId)"
						:trace-route="taskTraceRoute"
						:retryable-error="isRetryableChatError(group.finalMessage)"
						:retry-message-id="
							group.finalMessage?.id === retryErrorMessageId ? retryMessageId : undefined
						"
						:retry-disabled="retryDisabled"
						@retry="emit('retry', $event)"
					/>
					<AgentChatRetryError
						v-else-if="group.finalMessage && isRetryableChatError(group.finalMessage)"
						:message="group.finalMessage.content"
						:retry-message-id="
							group.finalMessage.id === retryErrorMessageId ? retryMessageId : undefined
						"
						:retry-disabled="retryDisabled"
						@retry="emit('retry', $event)"
					/>
					<div
						v-else-if="group.finalMessage && getGroupResponseText(group)"
						:class="{ [$style.chatMessageError]: group.finalMessage.errorNotice }"
						:data-testid="group.finalMessage.errorNotice ? 'agent-chat-error-notice' : undefined"
					>
						<AgentMarkdownChunk
							:source="getGroupResponseText(group)"
							:can-open-build="standaloneBuilder && canSendToAssistant"
							@open-build="onBuildLink($event, group.finalMessage)"
						/>
					</div>
					<AgentBudgetNoticeCard
						v-for="notice in group.budgetNotices"
						:key="notice.id"
						:code="notice.code"
						:can-increase="canIncreaseForNotice(notice)"
						:pending="budgetIncreasePending"
						:project-id="projectId"
						:agent-id="agentId"
						@increase="emit('increase-budget', $event)"
					/>
					<AgentChatGuardrailReviewFailedCallout
						v-for="notice in group.guardrailNotices"
						:key="notice.id"
						:reason="notice.reason"
					/>
					<AgentChatGuardrailStopCallout
						v-if="modelGuardrailStop(group.id, group.guardrailStopCode)"
						:stop="modelGuardrailStop(group.id, group.guardrailStopCode)!"
					/>
					<AgentChatGuardrailStopCallout
						v-for="(failure, index) in getShownGuardrailCheckFailures(group.id)"
						:key="`guardrail-check-${index}`"
						:check-failure="failure"
					/>
					<AgentChatHostEvents :items="getGroupHostEventItems(group.id).end" />
					<slot v-if="group.id === replyEndGroupId" name="reply-end" />
					<template #actions v-if="shouldShowAssistantFooter(group.id)">
						<div :class="$style.messageFooter" :data-open="openMemoryFooterGroupId === group.id">
							<AgentChatMemoryUsed
								:memories="getMemoriesUsedInAssistantRun(group.id)"
								@update:open="setMemoryFooterOpen(group.id, $event)"
							/>
							<AgentChatMessageActions
								v-if="
									shouldShowAssistantActions(
										group.id,
										group.finalMessage,
										group.executionId ?? group.finalMessage?.executionId,
									)
								"
								:content="getAssistantRunContent(group.id)"
								:can-send-to-assistant="canSendToAssistant"
								@send-to-assistant="emit('sendToAssistant')"
							>
								<template v-if="group.finalMessage" #extra-actions>
									<slot
										name="message-actions"
										:message="group.finalMessage"
										:execution-id="group.executionId ?? group.finalMessage.executionId"
									/>
								</template>
							</AgentChatMessageActions>
						</div>
					</template>
					<AiTypingIndicator
						v-if="
							group.id === typingGroupId &&
							!group.awaitingInput &&
							!taskSummaryGroupIds.has(group.id) &&
							isStreamingStepEmpty(group)
						"
						:class="$style.typingIndicator"
					/>
					<slot
						v-if="$slots['after-reply'] && group.toolCalls.length > 0"
						name="after-reply"
						:group-id="group.id"
						:tool-calls="group.toolCalls"
						:complete="isReplyComplete(group.id, group.toolCalls)"
					/>
				</N8nChatMessage>
			</div>
			<div
				v-else
				:class="[
					$style.message,
					group.message.role === CHAT_MESSAGE_ROLE.USER ? $style.user : $style.assistant,
				]"
			>
				<AgentChatMessageAttachments
					v-if="
						(group.message.attachments?.length || showsReferences(group.message)) &&
						projectId &&
						agentId
					"
					:attachments="group.message.attachments ?? []"
					:project-id="projectId"
					:agent-id="agentId"
				>
					<slot
						v-if="showsReferences(group.message)"
						name="user-message-references"
						:message="group.message"
					/>
				</AgentChatMessageAttachments>
				<N8nText
					v-if="group.message.role === CHAT_MESSAGE_ROLE.USER && group.message.author"
					size="xsmall"
					color="text-light"
					:class="$style.author"
					data-testid="agent-chat-message-author"
				>
					{{ group.message.author.name }}
				</N8nText>
				<N8nChatMessage :role="group.message.role">
					<AgentChatHostEvents :items="getGroupHostEventItems(group.id).start" />
					<AgentChatActivity
						v-if="
							getGroupToolCalls(group.id).steps.length ||
							group.thinkingSegments.length ||
							getGroupHostEventItems(group.id).thinking.length ||
							getGroupTurn(group.id)?.trace.some((part) => part.type === 'text')
						"
						:tool-calls="getGroupToolCalls(group.id).steps"
						:parts="getGroupTurn(group.id)?.trace"
						:collapsed="getGroupTurn(group.id)?.collapsed"
						:work-duration-sec="getGroupTurn(group.id)?.workDurationSec"
						:thinking="{
							segments: group.thinkingSegments,
							...getThinkingLiveState(group),
							idleLabel: props.thinkingLabel,
							hostEvents: getGroupHostEventItems(group.id).thinking,
						}"
						:project-id="projectId"
						:agent-id="agentId"
						:can-fix-with-assistant="canSendToAssistant"
						:dismissed-tool-call-ids="dismissedFixToolCallIds"
						:execution-id="group.message.executionId"
						:host-events="getGroupHostEventItems(group.id).toolCalls"
						:guardrail-check-failures="guardrailCheckFailures.get(group.id)"
						:test-run="testRun"
						@fix-with-assistant="onFixWithAssistant(group, $event)"
					/>
					<div
						v-for="result in getGroupToolCalls(group.id).hostResults"
						:key="result.key"
						:class="$style.toolResult"
						data-testid="agent-chat-host-tool-result"
					>
						<component :is="result.renderer.component" :tool-call="result.toolCall" />
					</div>
					<template v-for="tc in group.message.toolCalls ?? []" :key="`wait-${tc.toolCallId}`">
						<N8nText
							v-if="externalWaitPlatform(tc)"
							size="small"
							color="text-light"
							data-testid="agent-chat-external-wait"
						>
							{{
								i18n.baseText('agents.chat.waitingExternal', {
									interpolate: { platform: externalWaitPlatform(tc)! },
								})
							}}
						</N8nText>
					</template>

					<AgentChatTaskSummary
						v-if="taskSummaryGroupIds.has(group.id)"
						:content="getGroupTurn(group.id)?.responseText ?? group.message.content"
						:preparing="
							group.message.status === CHAT_MESSAGE_STATUS.STREAMING ||
							(!!preparingSummary && group.id === tailSummaryId)
						"
						:trace-route="taskTraceRoute"
						:retryable-error="isRetryableChatError(group.message)"
						:retry-message-id="
							group.message.id === retryErrorMessageId ? retryMessageId : undefined
						"
						:retry-disabled="retryDisabled"
						@retry="emit('retry', $event)"
					/>
					<div
						v-else-if="group.message.role === CHAT_MESSAGE_ROLE.USER && group.message.content"
						:class="$style.chatMessage"
					>
						<AgentChatUserMessageText
							:images-only="imagesOnly"
							:text="group.message.content"
							:attachments="group.message.attachments"
						/>
					</div>
					<div
						v-else-if="group.message.stopReport"
						:class="$style.stopReply"
						data-testid="agent-chat-stop-reply"
					>
						<template
							v-if="
								group.message.content.trim() ||
								group.message.status !== CHAT_MESSAGE_STATUS.STREAMING
							"
						>
							<div :class="[$style.chatMessage, $style.stopReplyText]">
								<AgentMarkdownChunk
									v-if="group.message.content.trim()"
									:source="group.message.content"
								/>
								<p v-else>{{ i18n.baseText('agents.chat.tasks.inline.reportFailed') }}</p>
							</div>
							<N8nLink
								v-if="taskTraceRoute"
								:to="taskTraceRoute"
								theme="text"
								size="small"
								underline
							>
								{{ i18n.baseText('agents.chat.plan.viewTrace') }}
							</N8nLink>
						</template>
					</div>
					<div
						v-else-if="isStoppedMessage(group.message)"
						:class="$style.stoppedNotice"
						data-testid="agent-chat-stopped"
					>
						<N8nIcon icon="circle-x" size="small" />
						<span>{{ props.stoppedLabel ?? i18n.baseText('agentSessions.stopped') }}</span>
					</div>
					<template v-else>
						<AgentChatRetryError
							v-if="isRetryableChatError(group.message)"
							:message="group.message.content"
							:retry-message-id="
								group.message.id === retryErrorMessageId ? retryMessageId : undefined
							"
							:retry-disabled="retryDisabled"
							@retry="emit('retry', $event)"
						/>
						<template
							v-for="item in getMessageRenderItems(group.message, group.id)"
							v-else
							:key="item.key"
						>
							<div
								v-if="item.type === 'text'"
								:class="{ [$style.chatMessageError]: group.message.errorNotice }"
								:data-testid="group.message.errorNotice ? 'agent-chat-error-notice' : undefined"
							>
								<AgentMarkdownChunk
									:source="item.text"
									:can-open-build="standaloneBuilder && canSendToAssistant"
									@open-build="onBuildLink($event, group.message)"
								/>
							</div>
							<div v-else :class="$style.interactives">
								<InteractiveCard
									:payload="item.payload"
									@submit="
										(resumeData, onAccepted) =>
											onInteractiveSubmit(item.payload, resumeData, onAccepted)
									"
								/>
							</div>
						</template>
					</template>
					<AgentBudgetNoticeCard
						v-for="notice in group.message.budgetNotices ?? []"
						:key="notice.id"
						:code="notice.code"
						:can-increase="canIncreaseForNotice(notice)"
						:pending="budgetIncreasePending"
						:project-id="projectId"
						:agent-id="agentId"
						@increase="emit('increase-budget', $event)"
					/>
					<AgentChatGuardrailReviewFailedCallout
						v-for="notice in group.message.guardrailNotices ?? []"
						:key="notice.id"
						:reason="notice.reason"
					/>
					<AgentChatGuardrailStopCallout
						v-if="modelGuardrailStop(group.id, group.message.guardrailStopCode)"
						:stop="modelGuardrailStop(group.id, group.message.guardrailStopCode)!"
					/>
					<AgentChatGuardrailStopCallout
						v-for="(failure, index) in getShownGuardrailCheckFailures(group.id)"
						:key="`guardrail-check-${index}`"
						:check-failure="failure"
					/>
					<AgentChatHostEvents :items="getGroupHostEventItems(group.id).end" />
					<slot v-if="group.id === replyEndGroupId" name="reply-end" />
					<template #after-actions>
						<N8nCallout
							v-if="group.id === changeRequestGroupId"
							theme="info"
							icon="wand-sparkles"
							slim
							:class="$style.changeRequestNote"
							data-testid="agent-preview-change-request-note"
						>
							{{ i18n.baseText('agents.builder.preview.editRequest.note') }}
							<template #actions>
								<N8nIconButton
									icon="x"
									variant="ghost"
									size="xsmall"
									:class="$style.changeRequestDismiss"
									:aria-label="i18n.baseText('generic.dismiss')"
									:title="i18n.baseText('generic.dismiss')"
									data-testid="agent-preview-change-request-dismiss"
									@click="changeNoteDismissed = true"
								/>
							</template>
							<template #trailingContent>
								<N8nButton
									size="small"
									variant="outline"
									:class="$style.changeRequestAction"
									data-testid="agent-preview-change-request-link"
									@click="onEditWithAssistant(group.message.content)"
								>
									<template #icon><N8nIcon icon="sparkles" size="small" /></template>
									{{ i18n.baseText('agents.builder.preview.editRequest.action') }}
								</N8nButton>
							</template>
						</N8nCallout>
					</template>
					<template #actions v-if="shouldShowAssistantFooter(group.id)">
						<div :class="$style.messageFooter" :data-open="openMemoryFooterGroupId === group.id">
							<AgentChatMessageActions
								v-if="
									shouldShowAssistantActions(group.id, group.message, group.message.executionId)
								"
								:content="getAssistantRunContent(group.id)"
								:can-send-to-assistant="canSendToAssistant"
								@send-to-assistant="emit('sendToAssistant')"
							>
								<template #extra-actions>
									<slot
										name="message-actions"
										:message="group.message"
										:execution-id="group.message.executionId"
									/>
								</template>
							</AgentChatMessageActions>
							<AgentChatMemoryUsed
								:memories="getMemoriesUsedInAssistantRun(group.id)"
								@update:open="setMemoryFooterOpen(group.id, $event)"
							/>
						</div>
					</template>
					<AiTypingIndicator
						v-if="
							group.message.role === CHAT_MESSAGE_ROLE.ASSISTANT &&
							!taskSummaryGroupIds.has(group.id) &&
							group.message.status === CHAT_MESSAGE_STATUS.STREAMING &&
							!group.message.content &&
							!group.message.toolCalls?.length &&
							!hasOpenReasoning(group.message)
						"
						:class="$style.typingIndicator"
					/>
					<slot
						v-if="
							$slots['after-reply'] &&
							group.message.role === CHAT_MESSAGE_ROLE.ASSISTANT &&
							group.message.toolCalls?.length
						"
						name="after-reply"
						:group-id="group.id"
						:tool-calls="group.message.toolCalls"
						:complete="
							group.message.status !== CHAT_MESSAGE_STATUS.STREAMING &&
							isReplyComplete(group.id, group.message.toolCalls)
						"
					/>
				</N8nChatMessage>
			</div>
		</template>

		<div v-if="(preparingSummary || summaryMissing) && !tailSummaryId" :class="$style.message">
			<N8nChatMessage role="assistant">
				<AgentChatTaskSummary :preparing="!!preparingSummary" :trace-route="taskTraceRoute" />
			</N8nChatMessage>
		</div>
		<div
			v-else-if="
				(messagingState === 'checkingInput' || messagingState === 'checkingOutput') &&
				!tailSummaryId
			"
			:class="$style.message"
		>
			<div
				:class="$style.modelCheckStatus"
				role="status"
				aria-live="polite"
				data-testid="agent-chat-model-check-status"
			>
				<AiTypingIndicator :class="$style.typingIndicator" aria-hidden="true" />
				<N8nText size="small" color="text-light">{{ modelCheckLabel }}</N8nText>
			</div>
		</div>
		<div
			v-else-if="messagingState === 'waitingFirstChunk' && !tailSummaryId"
			:class="$style.message"
		>
			<div :class="$style.content">
				<AiTypingIndicator :class="$style.typingIndicator" />
			</div>
		</div>
		<div v-if="$slots.status" :class="$style.message">
			<slot name="status" />
		</div>
	</div>
</template>

<style lang="scss" module>
.messages {
	// A host panel can cover the end of the chat. The messages center in the space it leaves.
	width: calc(100% - var(--agent-chat-reserved-end, 0px));
	padding: var(--spacing--lg) var(--spacing--md) var(--spacing--sm);
	padding-bottom: var(--spacing--xl);
	display: flex;
	flex-direction: column;
	gap: var(--spacing--sm);
	max-width: var(--agent-chat-max-width, 800px);
	margin: 0 auto;
	// An offset, not a transform: a transform would move fixed-position descendants.
	position: relative;
	left: calc(var(--agent-chat-reserved-end, 0px) / -2);
}

// Sticks to the top of the view. The zero height and the negative margin
// cancel the flex gap, so the status takes no space.
.olderMessagesStatus {
	position: sticky;
	top: 0;
	z-index: 1;
	display: flex;
	justify-content: center;
	align-items: flex-start;
	height: 0;
	margin-bottom: calc(-1 * var(--spacing--sm));
	overflow: visible;
}

.olderMessagesError {
	display: flex;
	align-items: center;
	gap: var(--spacing--2xs);
	padding: var(--spacing--4xs) var(--spacing--4xs) var(--spacing--4xs) var(--spacing--sm);
	background-color: var(--background--surface);
	border: var(--border);
	border-radius: var(--radius--full);
	box-shadow: var(--shadow--xs);
}

.message {
	padding-top: var(--spacing--4xs);
}

.user {
	display: flex;
	flex-direction: column;
	align-items: flex-end;
}

.timestampDivider {
	align-self: center;
	padding: var(--spacing--sm) 0 var(--spacing--xs);
}

.content {
	display: flex;
	flex-direction: column;
	align-items: stretch;
}

/** Keep the actions visible while the memory popover is open. */
.message :has(> .messageFooter[data-open='true']) {
	opacity: 1;
}

.messageFooter {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: var(--spacing--2xs);
}

/**
 * Vertical stack for one or more interactive cards inside an assistant message.
 * Adds a small gap between adjacent cards (when a tool run produced several)
 * and vertical margins so the cards sit flush against neither the tool-step
 * list above nor any message text that follows (e.g. after a display-only card).
 */
.interactives {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--2xs);
	margin-top: var(--spacing--2xs);
	margin-bottom: var(--spacing--2xs);
}

/* A host component that replaces the default step of a finished tool call. */
.toolResult {
	margin-top: var(--spacing--2xs);
	margin-bottom: var(--spacing--2xs);
}

.stoppedNotice {
	display: flex;
	align-items: center;
	gap: var(--spacing--3xs);
	font-size: var(--font-size--2xs);
	color: var(--color--text--tint-1);
}

/* Stretches past the right-aligned user bubble it follows, and stacks the
   hand-off button under the note instead of squeezing it in beside the text.
   `stretch` gives the text row the full width the dismiss button needs to sit
   at its right edge, as the panel's error and warning banners do. */
.changeRequestNote {
	align-self: stretch;
	margin-top: var(--spacing--2xs);
	flex-direction: column;
	align-items: stretch;
	gap: var(--spacing--2xs);
}

.changeRequestDismiss {
	margin-left: auto;
	flex-shrink: 0;
}

/* Hugs its label instead of stretching with the row above it. */
.changeRequestAction {
	align-self: flex-start;
}

.stopReply {
	display: grid;
	grid-template-columns: minmax(0, 1fr) auto;
	align-items: baseline;
	gap: var(--spacing--sm);
}

.stopReplyText {
	min-width: 0;

	> p {
		margin: 0;
	}
}

.chatMessage {
	overflow-wrap: break-word;
	line-height: var(--line-height--xl);

	& + .chatMessage {
		margin-top: calc(var(--spacing--sm) + var(--spacing--4xs));
	}
}

.author {
	padding: 0 var(--spacing--sm) var(--spacing--4xs);
}

.chatMessageError {
	padding: var(--spacing--xs) var(--spacing--sm);
	border-radius: var(--radius--lg);
	background-color: var(--background--danger);
	border: var(--border-width) var(--border-style) var(--border-color--danger);
	color: var(--text-color--danger);
}

/* Takes the row of the thinking header that replaces it, so the dots have the
   same space above and below. */
.typingIndicator {
	align-items: center;
	height: calc(var(--font-size--sm) * var(--line-height--lg));
	margin-block: var(--spacing--4xs);
}

.modelCheckStatus {
	display: flex;
	align-items: center;
	gap: var(--spacing--xs);
}
</style>
