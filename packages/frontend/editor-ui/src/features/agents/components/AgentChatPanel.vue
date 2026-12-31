<script setup lang="ts">
import {
	computed,
	provide,
	readonly,
	ref,
	shallowRef,
	toRef,
	watch,
	onMounted,
	onBeforeUnmount,
	useTemplateRef,
	nextTick,
	type ComponentPublicInstance,
	type Ref,
} from 'vue';
import {
	N8nSpinner,
	N8nAiActivityStepGroup,
	N8nAttachment,
	N8nAttachmentGroup,
	N8nButton,
	N8nCallout,
	N8nIcon,
	N8nIconButton,
	N8nLink,
	N8nText,
	N8nTooltip,
	type IconName,
	N8nChatScrollArea,
	N8nScrollArea,
	type ChatInputTokenQueryEnd,
	type ChatScrollAreaExposed,
	type N8nChatInputTokenOptions,
} from '@n8n/design-system';
import {
	createReusableTemplate,
	useDocumentVisibility,
	useIntervalFn,
	useLocalStorage,
} from '@vueuse/core';
import { useI18n } from '@n8n/i18n';
import {
	type AgentChatMode,
	type AgentChatQueueItem,
	type AgentBuilderOpenSuspension,
	type AgentSseEvent,
	type AgentConfigValidationIssue,
	type ProviderAttachmentCapabilities,
	APPROVAL_TOOL_NAME,
	WAIT_TOOL_NAME,
	MAX_AGENT_CHAT_ATTACHMENT_SIZE_BYTES,
	MAX_AGENT_CHAT_ATTACHMENT_SIZE_MB,
	MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE,
	getProviderAttachmentCapabilities,
	acceptedMimeTypesFromCapabilities,
	AGENT_CHAT_DATA_ATTACHMENT_ACCEPT,
	AI_GATEWAY_MANAGED_TAG,
	agentUserActionSuspendSchema,
	type AgentBackgroundJobDto,
} from '@n8n/api-types';
import LowBalanceChatCard from '@/experiments/gatewayCreditsTopUpNudges/components/LowBalanceChatCard.vue';
import { useLowBalanceChatNudge } from '@/experiments/gatewayCreditsTopUpNudges/composables/useLowBalanceChatNudge';
import { useRootStore } from '@n8n/stores/useRootStore';
import { useUsersStore } from '@n8n/stores/users.store';
import { useToast } from '@n8n/composables/useToast';
import { useDeviceSupport } from '@n8n/composables/useDeviceSupport';
import ChatInputBase from '@/features/ai/shared/components/ChatInputBase.vue';
import { useScrollButtonBesideHeader } from '@/features/ai/shared/composables/useScrollButtonBesideHeader';
import ChatMessageQueue from '@/features/ai/shared/components/ChatMessageQueue.vue';
import type {
	ChatMessageQueueSteerAction,
	ChatMessageQueueItem,
} from '@/features/ai/shared/components/chatMessageQueue.types';
import { useAttachmentPreviews } from '@/features/ai/shared/composables/useAttachmentPreviews';
import { useAgentChatStream } from '../composables/useAgentChatStream';
import {
	findTailOpenInteractive,
	getMessageInteractives,
	parseApprovalInput,
} from '@/features/ai/shared/agentsChat/messageMappers';
import {
	AGENTS_CHAT_INTERACTION_EXTENSIONS,
	type AgentsChatInteractionExtension,
} from '@/features/ai/shared/agentsChat/interactionRegistry';
import AgentChatBusyNotice from './AgentChatBusyNotice.vue';
import AgentChatEmptyState from './AgentChatEmptyState.vue';
import AgentNewTestRunButton from './AgentNewTestRunButton.vue';
import AgentTestRunToolsNotice from './AgentTestRunToolsNotice.vue';
import type {
	ApprovalCardResume,
	ChatMessage,
	ChatMessageAttachment,
	ToolCall,
} from '@/features/ai/shared/agentsChat/types';
import { resolveFileMimeType } from '@/app/utils/fileUtils';
import { isFileAcceptedByAccept } from '@/features/ai/shared/utils/fileAccept';
import AgentChatMessageList from './AgentChatMessageList.vue';
import InteractiveCard from './interactive/InteractiveCard.vue';
import AgentChatPlan from './AgentChatPlan.vue';
import AgentChatTaskStopNotice from './AgentChatTaskStopNotice.vue';
import AgentScheduleTestNotice from './AgentScheduleTestNotice.vue';
import { isRetryableChatError } from '../utils/errors';
import { formatAgentElapsedTime } from '../utils/agent-elapsed-time';
import {
	mergeClientContextPatches,
	type AgentChatComposerAttachment,
	type AgentChatComposerChip,
} from '../utils/composer-attachments';
import type {
	AgentChatSend,
	AgentContinueLoadedEvent,
	AgentScheduleTest,
	AgentUsageUpdate,
	AgentSendToAssistantEvent,
	AgentJsonConfig,
} from '../types';
import { useAgentTelemetry } from '../composables/useAgentTelemetry';
import { buildAgentConfigFingerprint } from '../composables/agentTelemetry.utils';
import { AGENT_SESSION_DETAIL_VIEW, CHAT_MESSAGE_ROLE, TOOL_CALL_STATE } from '../constants';
import {
	isBudgetStopCode,
	budgetNoticeCodesForField,
	type BudgetAmountField,
} from '../utils/budget-config';
import { TIME } from '@/app/constants/durations';
import { LOCAL_STORAGE_AGENT_SCHEDULE_TEST_NOTICE_DISMISSED } from '@/app/constants/localStorage';
import { useAgentChatTaskControls } from '../composables/useAgentChatTaskControls';
import {
	getChatAttachmentUrl,
	resetAgentTestRun,
	type AgentChatChannel,
} from '../composables/useAgentApi';
import { useAgentTestRunTools } from '@/features/agents/composables/useAgentTestRunTools';
import type { AgentTestSimulationBackend } from '@/features/agents/components/chatMode/testSimulationBackend';
import { useAgentSafeTestingFlag } from '@/features/agents/composables/useAgentSafeTestingFlag';
import { AGENT_ATTACHMENT_URL_KEY, AGENT_PENDING_WAKEUP_IDS_KEY } from './agentChatInjectionKeys';
import ToolApprovalCard from '@/features/ai/shared/components/ToolApprovalCard.vue';

const IME_COMPOSITION_KEYCODE = 229;

const props = withDefaults(
	defineProps<{
		visible?: boolean;
		autofocus?: boolean;
		projectId: string;
		agentId: string;
		mode?: 'panel' | 'inline';
		continueSessionId?: string;
		newSession?: boolean;
		agentConfig: AgentJsonConfig | null;
		/** Shows this plain icon in the empty state instead of the agent's icon tile. */
		emptyStateIcon?: IconName;
		/** Replaces the model-derived attachment support, for pages that get no model. */
		attachmentCapabilities?: ProviderAttachmentCapabilities;
		/**
		 * Replaces the accepted file types, as an `accept` string. Use it for a
		 * host whose agent reads more types than its model, for example with a
		 * file tool.
		 */
		acceptedMimeTypes?: string;
		agentStatus: 'draft' | 'production';
		connectedTriggers: string[];
		canSendToAssistant?: boolean;
		dismissedFixToolCallIds?: string[];
		beforeSend?: (message: AgentChatSend) => Promise<void> | void;
		inputDraft?: string;
		backgroundJobsActive?: boolean;
		/** `'chat'` (default) talks to the builder's draft/test chat; `'n8n-chat'` talks to the published n8n Chat channel; `'system'` talks to a system agent, such as the n8n Assistant. */
		channel?: AgentChatChannel;
		/** Safe-testing execution mode for preview chats (`'test'` or `'live'`). Omitted when the flag is off. */
		chatMode?: AgentChatMode;
		/**
		 * The n8n Chat entry page: centers the empty state and the composer together until a
		 * new chat gets its first message, and shows that message right away when sent.
		 */
		centerEmptyState?: boolean;
		/** Slides the composer from the centered empty state to the bottom on the first send. */
		animateComposerMove?: boolean;
		budgetCards?: boolean;
		/**
		 * Persists a raised budget cap. Omitted when the user cannot edit the
		 * agent (or editing is locked) — the notice cards then hide the
		 * increase action. Resolves true once the new cap is saved.
		 */
		increaseBudget?: (payload: { field: BudgetAmountField; amount: number }) => Promise<boolean>;
		/**
		 * Builds the client context that is sent with each new message (for
		 * example the user's time zone), from the text of that message. Project
		 * agents ignore it.
		 */
		clientContext?: (message: { text: string }) => Record<string, unknown> | undefined;
		/**
		 * Enables @-mentions in addition to inline images. A token stays
		 * in the message text as `[@label](n8n-resource://…)`, and the sent message
		 * shows it in place.
		 */
		inlineTokens?: N8nChatInputTokenOptions;
		/**
		 * The resources that a sent message shows, from the client context it
		 * sends. The `user-message-references` slot renders them.
		 */
		messageReferences?: (clientContext: Record<string, unknown> | undefined) => unknown[];
		/**
		 * Replaces the default composer placeholder. The placeholders for an open
		 * question card and for a non-empty queue still take priority.
		 */
		placeholder?: string;
		placeholderPreview?: Readonly<Ref<string | undefined>>;
		composerHeight?: string;
		/** The most characters the composer accepts. Without it, the composer default applies. */
		maxLength?: number;
		/**
		 * Shows the attach button of the composer. A host that opens the file
		 * picker from its own `footer-start` menu sets this to false and calls
		 * the exposed `openFilePicker`.
		 */
		showAttachButton?: boolean;
		attachButtonIcon?: 'paperclip' | 'plus';
		/**
		 * When true, a host send made while a card waits for an answer cancels the
		 * card and steers the run with the message. When false, the send is blocked
		 * and its text stays as the user's draft, so the card must be answered first.
		 */
		steerOpenCards?: boolean;
		/**
		 * Card types of the host agent. Only this chat maps and renders them. The
		 * list is read once, when the panel is set up.
		 */
		interactionExtensions?: readonly AgentsChatInteractionExtension[];
		/**
		 * Disables the composer, for example when the host knows the server would
		 * refuse the turn. Cards that wait for an answer stay usable. Host sends are
		 * not blocked; use `beforeSend` to refuse them.
		 */
		disabled?: boolean;
		/** Why a schedule test cannot run again now, for example while the agent builds. */
		scheduleTestDisabledReason?: string;
		/** The problems that keep the agent from running, for the Run again tooltip. */
		scheduleTestValidationIssues?: AgentConfigValidationIssue[];
		/** Run again is loading the schedule and opening its new session. */
		scheduleTestRunning?: boolean;
		/** Replaces the generic "Thinking" of the thinking blocks. The Assistant sets it. */
		thinkingLabel?: string;
		/** Replaces the generic "Session stopped" of a stopped turn. The Assistant sets it. */
		stoppedLabel?: string;
	}>(),
	{
		visible: true,
		mode: 'panel',
		continueSessionId: undefined,
		newSession: false,
		canSendToAssistant: false,
		dismissedFixToolCallIds: () => [],
		beforeSend: undefined,
		inputDraft: undefined,
		backgroundJobsActive: false,
		channel: 'chat',
		chatMode: undefined,
		centerEmptyState: false,
		animateComposerMove: false,
		budgetCards: false,
		increaseBudget: undefined,
		clientContext: undefined,
		inlineTokens: undefined,
		messageReferences: undefined,
		placeholder: undefined,
		showAttachButton: true,
		acceptedMimeTypes: undefined,
		attachButtonIcon: 'paperclip',
		steerOpenCards: true,
		interactionExtensions: () => [],
		disabled: false,
	},
);

const emit = defineEmits<{
	'update:streaming': [streaming: boolean];
	'update:inputDraft': [value: string];
	'content-change': [hasContent: boolean];
	/** The composer text became empty: a send or the user cleared it. `sendHostMessage` does not. */
	'draft-cleared': [];
	'continue-loaded': [event: AgentContinueLoadedEvent];
	'usage-updated': [event: AgentUsageUpdate];
	'session-created': [sessionId: string];
	'initial-consumed': [];
	back: [];
	'open-build': [];
	'send-to-assistant': [event?: AgentSendToAssistantEvent];
	/** The chat's first user message, for a host to title a thread that has no title yet. */
	'first-user-message': [text: string | undefined];
	/** The agent became unavailable in this channel (unpublished before send, or mid-run/resume). */
	'agent-unavailable': [];
	/** Test the schedule of this schedule test session again, in a new session. */
	'schedule-test-run-again': [taskId: string];
	/** Leave a schedule test session for a new, normal session. */
	'schedule-test-chat': [];
	/**
	 * The server accepted a new message. Answers to an open card do not emit this.
	 * `clientContext` is the context sent with it: the `clientContext` prop, then
	 * the patches of the composer chips.
	 */
	'message-accepted': [
		payload: { text: string; files: File[]; clientContext?: Record<string, unknown> },
	];
	/** Each event of the chat stream, as received. A host can keep them for a debug export. */
	'stream-event': [event: AgentSseEvent];
	/** The user removed the card of a staged chip. The panel already dropped the chip. */
	'composer-attachment-removed': [id: string];
	/** With `inlineTokens`: the query after `@`, or `undefined` with the reason when it ends without a pick. */
	'token-query': [query: string | undefined, end?: ChatInputTokenQueryEnd];
	/**
	 * The chat posts a new message now, before the server answers, so a refused
	 * send emits this too. Typed text that cancels an open card emits this, but
	 * answers to the card do not.
	 */
	'message-sending': [
		payload: {
			text: string;
			files: File[];
			clientContext?: Record<string, unknown>;
			isFirstMessage: boolean;
		},
	];
	'new-test-run': [];
}>();

defineSlots<{
	/**
	 * Replaces the default empty state. `simulationBackend` is the simulator of a
	 * safe test chat, or `undefined` while the server does not report it.
	 */
	'empty-state'?: (props: {
		simulationBackend: AgentTestSimulationBackend | undefined;
		/** The model of the agent can make up replies of its tools in a test chat. */
		mayUseAgentModel: boolean;
	}) => unknown;
	/** Content between the transcript and the composer, for example offers. */
	'inline-offers'?: () => unknown;
	/** Content docked above the composer, for example a checklist. */
	'above-input'?: () => unknown;
	/**
	 * Chips that the host draws above the attachment cards, for example chips
	 * with `hostRendered`. The panel shows the other staged chips as cards, in
	 * one group with the files.
	 */
	'composer-attachments'?: () => unknown;
	/**
	 * Controls at the start of the composer footer. `disabled` is true while the
	 * composer does not take input, as for the built-in attach button.
	 */
	'footer-start'?: (props: { disabled: boolean }) => unknown;
	/**
	 * Content directly above the composer, or above a card that replaces it.
	 * The scroll-to-bottom button shares its line.
	 */
	'composer-header'?: () => unknown;
	/** Controls at the end of the composer footer, next to the send button. */
	'composer-actions'?: () => unknown;
	/**
	 * Actions for a finished agent reply, next to the default copy action.
	 * `executionId` is the agent execution of the turn, when it is known.
	 */
	'message-actions'?: (props: { message: ChatMessage; executionId?: string }) => unknown;
	/**
	 * Content rendered directly below an assistant reply that executed tool calls.
	 * `streaming` is true while a reply of this chat streams or a send waits to start,
	 * also below a complete reply.
	 */
	'after-reply'?: (props: {
		groupId: string;
		toolCalls: ToolCall[];
		complete: boolean;
		streaming: boolean;
	}) => unknown;
	/** Content below the composer. */
	'input-footer'?: () => unknown;
	/** The `references` of a user message, for example mentioned workflows. */
	'user-message-references'?: (props: { message: ChatMessage }) => unknown;
	/** Content below the composer or an approval card. */
	'composer-footer'?: () => unknown;
	/** A card that takes the place of the composer. An approval card still wins. The draft stays. */
	'composer-replacement'?: () => unknown;
}>();

const locale = useI18n();
const { isMacOs } = useDeviceSupport();
const rootStore = useRootStore();
const usersStore = useUsersStore();
const agentTelemetry = useAgentTelemetry();
const toast = useToast();

const {
	capabilities,
	messages,
	queuedMessages,
	removingQueueIds,
	steeringQueueIds,
	canSteer,
	steerQueuedMessage,
	removeQueuedMessage,
	reorderQueuedMessage,
	isReorderingQueue,
	isSubmitting,
	isLoadingHistory,
	hasOlderMessages,
	loadOlderMessages,
	getFullHistory,
	isStreaming,
	isStreamAttached,
	refresh,
	isCancelling,
	messagingState,
	fatalError,
	warnings,
	loadHistory,
	clearHistory,
	sendMessage,
	stopGenerating,
	requestTaskStop,
	detachStream,
	resume,
	cancelAndSteer,
	dismissFatalError,
	serverBusy,
	dismissServerBusy,
	dismissWarning,
	clearBudgetNotices,
	sessionTestTaskId,
} = useAgentChatStream({
	projectId: toRef(props, 'projectId'),
	agentId: toRef(props, 'agentId'),
	continueSessionId: toRef(props, 'continueSessionId'),
	newSession: toRef(props, 'newSession'),
	channel: toRef(props, 'channel'),
	chatMode: toRef(props, 'chatMode'),
	onHistoryLoaded: (count) => {
		if (props.continueSessionId) {
			emit('continue-loaded', { sessionId: props.continueSessionId, count });
		}
	},
	onSessionCreated: (sessionId) => emit('session-created', sessionId),
	onUsageUpdated: (update) => emit('usage-updated', update),
	onAgentUnavailable: () => emit('agent-unavailable'),
	budgetCards: props.budgetCards,
	interactionExtensions: props.interactionExtensions,
	onStreamEvent: (event) => emit('stream-event', event),
	messageReferences: (clientContext) => props.messageReferences?.(clientContext) ?? [],
});

provide(
	AGENTS_CHAT_INTERACTION_EXTENSIONS,
	computed(() => props.interactionExtensions),
);

const editingQueueId = ref<string>();
provide(AGENT_ATTACHMENT_URL_KEY, (attachmentId) =>
	getChatAttachmentUrl(
		rootStore.restApiContext,
		props.projectId,
		props.agentId,
		attachmentId,
		props.channel,
		props.continueSessionId,
	),
);

// The stream adds a sent message only once its run starts. On the entry page the first
// message shows right away instead, so the page doesn't sit in its empty state meanwhile.
const firstMessagePreview = ref<ChatMessage>();
// Queue item of the previewed message, once the server has queued it.
const previewQueueId = ref<string>();
const isPreviewingFirstMessage = computed(
	() => !!firstMessagePreview.value && messages.value.length === 0,
);
const queueRows = computed(() =>
	isPreviewingFirstMessage.value
		? queuedMessages.value.filter((item) => item.id !== previewQueueId.value)
		: queuedMessages.value,
);
const queueExpanded = ref(false);
const queueOrder = shallowRef<AgentChatQueueItem[]>();
const displayedQueueRows = computed(() => queueOrder.value ?? queueRows.value);
const queueDisplayItems = computed<ChatMessageQueueItem[]>(() =>
	displayedQueueRows.value.map((item) => ({
		id: item.id,
		message: item.message,
		attachmentNames: item.attachments?.map((attachment) => attachment.fileName),
		notice: item.steeringExecutionId ? locale.baseText('agents.chat.queue.steering') : undefined,
	})),
);
const queueSteerAction = computed<ChatMessageQueueSteerAction>(() => ({
	label: locale.baseText('agents.chat.queue.steer'),
	tooltip: locale.baseText('agents.chat.queue.steerTooltip'),
	icon: 'corner-down-right',
}));

function isDisplayedQueueItemBusy(item: ChatMessageQueueItem) {
	const queuedItem = displayedQueueRows.value.find((entry) => entry.id === item.id);
	return !queuedItem || isQueueItemBusy(queuedItem);
}

function editQueuedMessage(id: string) {
	const item = queuedMessages.value.find((entry) => entry.id === id);
	if (item) void startQueueEdit(item);
}

async function loadChatAttachmentFile(attachment: ChatMessageAttachment): Promise<File> {
	if (attachment.file) return attachment.file;
	if (!attachment.fileId) throw new Error('Attachment is unavailable');
	const url = getChatAttachmentUrl(
		rootStore.restApiContext,
		props.projectId,
		props.agentId,
		attachment.fileId,
		props.channel,
	);
	const response = await fetch(url, { credentials: 'include' });
	if (!response.ok) throw new Error(`Attachment download failed: ${response.status}`);
	return new File([await response.blob()], attachment.fileName, { type: attachment.mimeType });
}

async function startQueueEdit(item: AgentChatQueueItem) {
	// A disabled composer could not send the message again, so it stays queued.
	if (isInputLocked.value || hasDraft.value || isQueueItemBusy(item) || isSubmissionBlocked.value) {
		return;
	}
	queueExpanded.value = true;
	const target = {
		projectId: props.projectId,
		agentId: props.agentId,
		continueSessionId: props.continueSessionId,
	};
	function isCurrentTarget() {
		return (
			!disposed &&
			props.projectId === target.projectId &&
			props.agentId === target.agentId &&
			props.continueSessionId === target.continueSessionId
		);
	}
	editingQueueId.value = item.id;
	try {
		/** Load attachments before removal so a failed download leaves the message queued. */
		const files = await Promise.all(
			(item.attachments ?? []).map((attachment) =>
				loadChatAttachmentFile({ ...attachment, fileId: attachment.id }),
			),
		);
		if (!isCurrentTarget() || hasDraft.value) return;
		const result = await removeQueuedMessage(item.id);
		if (result !== 'removed' || !isCurrentTarget()) return;
		inputText.value = item.message;
		attachedFiles.value = files;
		editingQueueId.value = undefined;
		await nextTick();
		if (isCurrentTarget()) focusInput();
	} catch (error) {
		if (isCurrentTarget()) toast.showError(error, locale.baseText('agents.chat.queue.removeError'));
	} finally {
		if (isCurrentTarget()) editingQueueId.value = undefined;
	}
}

/** Allows Option/Alt + Up to edit the last sent queued message */
function onChatInputKeydown(event: KeyboardEvent) {
	/** Keep text navigation, modified shortcuts, and composition unchanged. */
	if (
		event.key === 'ArrowUp' &&
		event.target instanceof HTMLElement &&
		event.target === chatInput.value?.getEditorElement() &&
		!inputText.value &&
		!event.defaultPrevented &&
		!event.altKey &&
		!event.ctrlKey &&
		!event.metaKey &&
		!event.shiftKey &&
		!event.isComposing &&
		event.keyCode !== IME_COMPOSITION_KEYCODE &&
		!event.repeat &&
		hasAttachmentCards.value &&
		removingAttachments.value.size === 0
	) {
		event.preventDefault();
		event.stopPropagation();
		attachmentGroupRef.value?.focus();
		return;
	}

	if (
		!(event.target instanceof HTMLElement) ||
		event.target !== chatInput.value?.getEditorElement() ||
		event.key !== 'ArrowUp' ||
		!event.altKey ||
		event.ctrlKey ||
		event.metaKey ||
		event.shiftKey ||
		event.isComposing ||
		event.repeat ||
		hasDraft.value ||
		isSubmissionBlocked.value
	) {
		return;
	}
	const item = queueRows.value.at(-1);
	if (!item || isQueueItemBusy(item)) return;
	event.preventDefault();
	event.stopPropagation();
	void startQueueEdit(item);
}

function isQueueItemBusy(item: AgentChatQueueItem) {
	return (
		!!editingQueueId.value ||
		isReorderingQueue.value ||
		!!item.steeringExecutionId ||
		steeringQueueIds.value.has(item.id) ||
		removingQueueIds.value.has(item.id)
	);
}
function canMoveQueueItem(items: AgentChatQueueItem[], from: number, to: number) {
	if (editingQueueId.value || from === to || !items[from] || !items[to]) return false;
	// The preview hides a queued item, so a reorder would send a stale queue order.
	if (isPreviewingFirstMessage.value && previewQueueId.value) return false;
	return !items.slice(Math.min(from, to), Math.max(from, to) + 1).some(isQueueItemBusy);
}
function canDragQueueItem(index: number) {
	const items = displayedQueueRows.value;
	return canMoveQueueItem(items, index, index - 1) || canMoveQueueItem(items, index, index + 1);
}
function startQueueDrag() {
	queueOrder.value = [...queueRows.value];
	queueExpanded.value = true;
}
function canDropQueueItem(event: { draggedContext: { index: number; futureIndex: number } }) {
	const { index, futureIndex } = event.draggedContext;
	return canMoveQueueItem(displayedQueueRows.value, index, futureIndex);
}
function endQueueDrag(event: { oldIndex?: number; newIndex?: number }) {
	const items = queueOrder.value;
	queueOrder.value = undefined;
	if (items && event.oldIndex !== undefined && event.newIndex !== undefined) {
		void moveQueueItem(items, event.oldIndex, event.newIndex);
	}
}
async function moveQueueItem(items: AgentChatQueueItem[], from: number, to: number) {
	if (!canMoveQueueItem(items, from, to)) return;
	const item = items[from];
	const reordered = [...items];
	reordered.splice(from, 1);
	reordered.splice(to, 0, item);
	queueOrder.value = reordered;
	queueExpanded.value = true;
	await reorderQueuedMessage(
		item.id,
		items[to].id,
		items.filter((entry) => !entry.steeringExecutionId).map((entry) => entry.id),
	);
	if (queueOrder.value !== reordered) return;
	queueOrder.value = undefined;
}

const {
	currentPlan,
	planExpanded,
	planStopActive,
	planCardProps,
	showPlanCard,
	backgroundJobs,
	showBackgroundJobs,
	canStopBackgroundJobs,
	backgroundStoppingIds,
	backgroundStopLabel,
	pendingWakeups,
	showPendingWakeups,
	cancellingWakeups,
	cancelWakeups,
	tasksStopping,
	stopDisabled,
	stopNotice,
	preparingSummary,
	summaryMissing,
	stopTasks,
	respondToApproval,
} = useAgentChatTaskControls({
	projectId: () => props.projectId,
	agentId: () => props.agentId,
	threadId: () => props.continueSessionId,
	channel: () => props.channel,
	backgroundJobsActive: () => props.backgroundJobsActive,
	visible: () => props.visible,
	messages: () => messages.value,
	requestStop: requestTaskStop,
	hasPendingApprovals: () => hasDockedCard.value,
	focusInput,
});

provide(
	AGENT_PENDING_WAKEUP_IDS_KEY,
	computed(() => new Set(pendingWakeups.value.map((timer) => timer.id))),
);

/**
 * The user took control of the job's browser without a request. The job waits for them to give
 * it back, but nothing asks them for anything, so it shows as running.
 */
function isUserTakeover(job: Pick<AgentBackgroundJobDto, 'status' | 'userAction'>): boolean {
	return (
		job.status === 'suspended' &&
		agentUserActionSuspendSchema.safeParse(job.userAction?.suspendPayload).data?.requestedBy ===
			'user'
	);
}
const backgroundRunningCount = computed(
	() =>
		backgroundJobs.value.filter((job) => job.status === 'running' || isUserTakeover(job)).length,
);
const backgroundInProgress = computed(
	() => backgroundRunningCount.value > 0 || backgroundStoppingIds.value.size > 0,
);
const backgroundTitle = computed(() => {
	const stoppingCount = backgroundStoppingIds.value.size;

	if (stoppingCount > 0) {
		return locale.baseText('agents.chat.backgroundTasks.stoppingCount', {
			adjustToNumber: stoppingCount,
			interpolate: { count: stoppingCount },
		});
	}

	const suspended = backgroundJobs.value.filter(
		(job) => job.status === 'suspended' && !isUserTakeover(job),
	);
	if (suspended.some((job) => job.userAction)) {
		return locale.baseText('agents.chat.backgroundTasks.status.waitingForYou');
	}
	if (suspended.length > 0) {
		return locale.baseText('agents.chat.backgroundTasks.status.suspended');
	}

	const count = backgroundRunningCount.value;

	return locale.baseText('agents.chat.backgroundTasks.runningCount', {
		adjustToNumber: count,
		interpolate: { count },
	});
});
const backgroundTraceRoute = computed(() => ({
	name: AGENT_SESSION_DETAIL_VIEW,
	params: {
		projectId: props.projectId,
		agentId: props.agentId,
		threadId: props.continueSessionId,
	},
}));
const backgroundJobStatuses = computed(() => ({
	stopping: {
		icon: 'loader-circle',
		label: locale.baseText('agents.chat.backgroundTasks.status.stopping'),
	},
	paused: {
		icon: 'circle-pause',
		label: locale.baseText('agents.chat.backgroundTasks.status.paused'),
	},
	running: {
		icon: 'loader-circle',
		label: locale.baseText('agents.chat.backgroundTasks.status.running'),
	},
	completed: {
		icon: 'circle-check',
		label: locale.baseText('agents.chat.backgroundTasks.status.completed'),
	},
	failed: { icon: 'circle-x', label: locale.baseText('agents.chat.backgroundTasks.status.failed') },
	cancelled: {
		icon: 'circle-x',
		label: locale.baseText('agents.chat.backgroundTasks.status.cancelled'),
	},
	waiting: {
		icon: 'circle',
		label: locale.baseText('agents.chat.backgroundTasks.status.waiting'),
	},
	suspended: {
		icon: 'circle-pause',
		label: locale.baseText('agents.chat.backgroundTasks.status.suspended'),
	},
	waitingForYou: {
		icon: 'circle-pause',
		label: locale.baseText('agents.chat.backgroundTasks.status.waitingForYou'),
	},
}));

const backgroundApproval = computed(() => {
	if (!props.backgroundJobsActive) return undefined;

	for (const job of backgroundJobs.value) {
		if (job.status !== 'suspended' || !job.approval) continue;

		const input = parseApprovalInput(job.approval.suspendPayload);

		if (input) return { id: job.id, title: job.title, approval: job.approval, input };
	}

	return undefined;
});
const pendingApproval = computed(() => {
	const tail = messages.value.at(-1);
	if (!tail) return undefined;
	for (const payload of getMessageInteractives(tail)) {
		if (
			payload.toolName !== APPROVAL_TOOL_NAME ||
			payload.resolvedAt !== undefined ||
			!payload.runId
		) {
			continue;
		}
		return { runId: payload.runId, toolCallId: payload.toolCallId, input: payload.input };
	}
	return undefined;
});
const hasPendingApprovals = computed(
	() => pendingApproval.value !== undefined || backgroundApproval.value !== undefined,
);
/**
 * The open question of the last turn. It takes the place of the composer, as an
 * approval does. A waiting card stays in the conversation: the workflow answers it.
 */
const composerCard = computed(() => {
	const payload = findTailOpenInteractive(messages.value);
	if (!payload?.runId || payload.toolName === APPROVAL_TOOL_NAME) return undefined;
	return payload.toolName === WAIT_TOOL_NAME ? undefined : payload;
});
const hasDockedCard = computed(() => hasPendingApprovals.value || composerCard.value !== undefined);

function resumeComposerCard(resumeData: unknown, onAccepted?: () => void) {
	const card = composerCard.value;
	if (!card?.runId) return;
	void resume({ runId: card.runId, toolCallId: card.toolCallId, resumeData }, onAccepted);
}
const pendingBackgroundResponses = ref(new Set<string>());

async function respondToBackgroundApproval(
	approval: AgentBuilderOpenSuspension,
	resumeData: ApprovalCardResume,
) {
	if (pendingBackgroundResponses.value.has(approval.toolCallId)) return;
	pendingBackgroundResponses.value.add(approval.toolCallId);
	const target = {
		projectId: props.projectId,
		agentId: props.agentId,
		continueSessionId: props.continueSessionId,
	};
	try {
		await respondToApproval({ runId: approval.runId, toolCallId: approval.toolCallId, resumeData });
	} catch (error) {
		if (
			disposed ||
			!props.visible ||
			props.projectId !== target.projectId ||
			props.agentId !== target.agentId ||
			props.continueSessionId !== target.continueSessionId
		)
			return;
		toast.showError(error, locale.baseText('agents.chat.backgroundTasks.approvalError'));
	} finally {
		pendingBackgroundResponses.value.delete(approval.toolCallId);
	}
}
const backgroundJobRows = computed(() =>
	backgroundJobs.value.map((job) => {
		const stopping = backgroundStoppingIds.value.has(job.id);
		const stopped =
			job.status === 'paused' ||
			(job.kind === 'workflow' && job.status === 'cancelled' && job.pauseRequested);
		let indicator = backgroundJobStatuses.value[job.status];
		if (stopping) indicator = backgroundJobStatuses.value.stopping;
		else if (stopped) indicator = backgroundJobStatuses.value.paused;
		else if (job.kind === 'workflow' && job.status === 'running')
			indicator = backgroundJobStatuses.value.waiting;
		else if (isUserTakeover(job)) indicator = backgroundJobStatuses.value.running;
		else if (job.status === 'suspended' && job.userAction)
			indicator = backgroundJobStatuses.value.waitingForYou;
		return {
			...job,
			stopping,
			stopped,
			label: locale.baseText(
				job.kind === 'workflow'
					? 'agents.chat.backgroundTasks.workflow'
					: job.kind === 'approval'
						? 'agents.chat.backgroundTasks.approvalFor'
						: 'agents.chat.backgroundTasks.subagent',
				{ interpolate: { title: job.title } },
			),
			indicator,
		};
	}),
);
const now = ref(Date.now());
const documentVisibility = useDocumentVisibility();
const { pause: pauseTimer, resume: resumeTimer } = useIntervalFn(
	() => {
		now.value = Date.now();
	},
	TIME.SECOND,
	{ immediate: false },
);
watch(
	() =>
		props.backgroundJobsActive &&
		(backgroundInProgress.value || showPendingWakeups.value) &&
		documentVisibility.value === 'visible',
	(active) => {
		if (active) {
			now.value = Date.now();
			resumeTimer();
		} else pauseTimer();
	},
	{ immediate: true },
);
const backgroundElapsed = computed(() => {
	const startedAt = backgroundJobs.value[0]?.startedAt;
	const start = startedAt ? Date.parse(startedAt) : now.value;
	const end = backgroundInProgress.value
		? now.value
		: Math.max(...backgroundJobs.value.map((job) => Date.parse(job.settledAt ?? '') || now.value));
	return formatAgentElapsedTime(end - start);
});

function formatWakeupCountdown(wakeAtIso: string, currentMs: number): string {
	const targetMs = Date.parse(wakeAtIso);
	if (!Number.isFinite(targetMs)) return '0:00';
	const remainingMs = Math.max(0, targetMs - currentMs);
	const days = Math.floor(remainingMs / TIME.DAY);
	if (days >= 1) {
		const remainderMs = remainingMs % TIME.DAY;
		return `${days}d ${formatAgentElapsedTime(remainderMs)}`;
	}
	return formatAgentElapsedTime(remainingMs);
}

const nextPendingWakeup = computed(() => pendingWakeups.value[0] ?? null);
const wakeupRemainingMs = computed(() => {
	if (!nextPendingWakeup.value) return 0;
	const targetMs = Date.parse(nextPendingWakeup.value.wakeAt);
	return Number.isFinite(targetMs) ? Math.max(0, targetMs - now.value) : 0;
});
const wakeupTitle = computed(() => {
	const count = pendingWakeups.value.length;
	if (count === 1 && wakeupRemainingMs.value <= 0) {
		return locale.baseText('agents.chat.wakeups.wakingSoon');
	}
	return locale.baseText('agents.chat.wakeups.waitingCount', {
		adjustToNumber: count,
		interpolate: { count },
	});
});
const wakeupCountdown = computed(() =>
	nextPendingWakeup.value ? formatWakeupCountdown(nextPendingWakeup.value.wakeAt, now.value) : '',
);
const wakeupStopLabel = computed(() =>
	cancellingWakeups.value
		? locale.baseText('agents.chat.wakeups.stopping')
		: locale.baseText('agents.chat.wakeups.stop', {
				adjustToNumber: pendingWakeups.value.length,
			}),
);
const wakeupRows = computed(() =>
	pendingWakeups.value.map((timer) => ({
		id: timer.id,
		reason: timer.reason,
		isNewSession: timer.mode === 'new_session',
		countdown: formatWakeupCountdown(timer.wakeAt, now.value),
	})),
);

const attachedFiles = ref<File[]>([]);
/** Files and chip ids whose card plays its removal. */
const removingAttachments = ref(new Set<File | string>());

const { previewUrl, inlineImages } = useAttachmentPreviews(() => attachedFiles.value);
const composerTokens = computed(() => ({
	imagesOnly: !props.inlineTokens,
	...props.inlineTokens,
	images: inlineImages,
}));
const draftFileKeys = new WeakMap<File, number>();
let nextDraftFileKey = 0;

function draftFileKey(file: File): number {
	let key = draftFileKeys.get(file);
	if (key === undefined) {
		key = nextDraftFileKey++;
		draftFileKeys.set(file, key);
	}
	return key;
}

/** Host chips need text or files before the message can be sent. */
const composerAttachments = ref<AgentChatComposerAttachment[]>([]);
const cardChips = computed(() =>
	composerAttachments.value.map(({ chip }) => chip).filter((chip) => !chip.hostRendered),
);
const hasAttachmentCards = computed(
	() => cardChips.value.length > 0 || attachedFiles.value.length > 0,
);

/** Clear stale removal state only after the draft files or chips change. */
watch(
	() => [...attachedFiles.value, ...cardChips.value.map(({ id }) => id)],
	(items) => {
		for (const item of removingAttachments.value) {
			if (!items.includes(item)) removingAttachments.value.delete(item);
		}
	},
);
const chatInput = useTemplateRef<InstanceType<typeof ChatInputBase>>('chatInput');
const attachmentGroupRef =
	useTemplateRef<InstanceType<typeof N8nAttachmentGroup>>('attachmentGroupRef');
const backgroundJobCard = useTemplateRef<HTMLDivElement>('backgroundJobCard');
const backgroundJobStopButton =
	useTemplateRef<InstanceType<typeof N8nButton>>('backgroundJobStopButton');
const pendingWakeupsCard = useTemplateRef<HTMLDivElement>('pendingWakeupsCard');
const pendingWakeupsStopButton = useTemplateRef<InstanceType<typeof N8nButton>>(
	'pendingWakeupsStopButton',
);
const approvalCards = useTemplateRef<HTMLDivElement>('approvalCards');

function focusInput(options?: FocusOptions) {
	if (props.visible) chatInput.value?.focus(options);
}

/** Moves focus to the card that the run waits on, for a host that points the user to it. */
function focusOpenInteraction() {
	if (hasOpenApproval.value || composerCard.value) {
		approvalCards.value?.querySelector<HTMLElement>('button')?.focus();
		return;
	}
	// Any other open card, such as a waiting card, is the last card of the transcript.
	scrollArea.value?.scrollToBottom();
	focusInput();
}

let forceFocusPending = true;
watch(
	[chatInput, () => props.autofocus, () => props.visible],
	async ([input, autofocus, visible], [, previousAutofocus, wasVisible], onCleanup) => {
		if (!autofocus || !visible) {
			forceFocusPending = false;
			return;
		}
		if (!previousAutofocus || !wasVisible) forceFocusPending = true;
		if (!input) return;
		let cancelled = false;
		onCleanup(() => {
			cancelled = true;
		});
		await nextTick();
		if (cancelled || !props.autofocus || !props.visible || chatInput.value !== input) return;
		const activeElement = document.activeElement;
		if (
			!forceFocusPending &&
			activeElement instanceof HTMLElement &&
			activeElement !== document.body &&
			activeElement !== document.documentElement
		) {
			return;
		}
		forceFocusPending = false;
		focusInput();
	},
);

watch(
	[
		showBackgroundJobs,
		canStopBackgroundJobs,
		showPendingWakeups,
		cancellingWakeups,
		hasDockedCard,
		() => props.projectId,
		() => props.agentId,
		() => props.continueSessionId,
		() => props.visible,
	],
	async (
		[shown, stopShown, wakeupsShown, wakeupsCancelling, approvalsShown, ...target],
		[
			wasShown,
			stopWasShown,
			wakeupsWereShown,
			wakeupsWereCancelling,
			approvalsWereShown,
			...previousTarget
		],
		onCleanup,
	) => {
		const removedFocusedControl =
			(!shown && wasShown && backgroundJobCard.value?.contains(document.activeElement)) ||
			(!stopShown &&
				stopWasShown &&
				backgroundJobStopButton.value?.$el === document.activeElement) ||
			(!wakeupsShown &&
				wakeupsWereShown &&
				pendingWakeupsCard.value?.contains(document.activeElement)) ||
			(wakeupsCancelling &&
				!wakeupsWereCancelling &&
				pendingWakeupsStopButton.value?.$el === document.activeElement) ||
			(!approvalsShown &&
				approvalsWereShown &&
				approvalCards.value?.contains(document.activeElement));
		if (
			!removedFocusedControl ||
			!props.visible ||
			target.some((value, index) => value !== previousTarget[index])
		) {
			return;
		}

		let cancelled = false;
		onCleanup(() => {
			cancelled = true;
		});
		// Check focus before the control disappears, then wait for the composer to update.
		await nextTick();
		if (
			cancelled ||
			disposed ||
			!props.visible ||
			hasDockedCard.value ||
			document.activeElement !== document.body
		) {
			return;
		}
		focusInput({ preventScroll: true });
	},
);

const attachmentCapabilities = computed(() => {
	if (props.attachmentCapabilities) return props.attachmentCapabilities;
	const model = props.agentConfig?.model;
	return model ? getProviderAttachmentCapabilities(model) : undefined;
});
// Data files work with every model, so the attach button shows unless the host turns uploads off.
const showAttach = computed(() =>
	props.acceptedMimeTypes !== undefined ? props.acceptedMimeTypes.length > 0 : true,
);
const acceptedMimeTypes = computed(() => {
	if (props.acceptedMimeTypes !== undefined) return props.acceptedMimeTypes;
	const capabilities = attachmentCapabilities.value;
	return [
		capabilities ? acceptedMimeTypesFromCapabilities(capabilities) : '',
		AGENT_CHAT_DATA_ATTACHMENT_ACCEPT,
	]
		.filter(Boolean)
		.join(',');
});

function handleFilesSelected(files: File[]) {
	const previousCount = inlineImages().length;
	stageFiles(files);
	getTokenEditor()?.insertImages(inlineImages().length - previousCount);
}

function stageFiles(files: File[]) {
	for (const file of files) {
		if (attachedFiles.value.length >= MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE) {
			toast.showMessage({
				type: 'error',
				title: locale.baseText('agents.chat.attachments.tooMany', {
					interpolate: { limit: String(MAX_AGENT_CHAT_ATTACHMENTS_PER_MESSAGE) },
				}),
			});
			break;
		}
		// Handed-off files (n8n Assistant picker) skip the composer's `accept` filter.
		if (
			!showAttach.value ||
			!isFileAcceptedByAccept(
				file.name,
				resolveFileMimeType(file.name, file.type),
				acceptedMimeTypes.value,
			)
		) {
			toast.showMessage({
				type: 'error',
				title: locale.baseText('agents.chat.attachments.unsupportedType', {
					interpolate: { fileName: file.name },
				}),
			});
			continue;
		}
		if (file.size > MAX_AGENT_CHAT_ATTACHMENT_SIZE_BYTES) {
			toast.showMessage({
				type: 'error',
				title: locale.baseText('agents.chat.attachments.tooLarge', {
					interpolate: {
						fileName: file.name,
						limit: String(MAX_AGENT_CHAT_ATTACHMENT_SIZE_MB),
					},
				}),
			});
			continue;
		}
		attachedFiles.value.push(file);
	}
}

/** The composer drops a file whose type is not accepted. Tell the user, the same as for a picked file. */
function handleFilesRejected(files: File[]) {
	for (const file of files) {
		toast.showMessage({
			type: 'error',
			title: locale.baseText('agents.chat.attachments.unsupportedType', {
				interpolate: { fileName: file.name },
			}),
		});
	}
}

function handleFileRemove(file: File) {
	attachedFiles.value = attachedFiles.value.filter((f) => f !== file);
}

const internalInputText = ref(props.inputDraft ?? '');
const inputText = computed<string>({
	get: () => (props.inputDraft !== undefined ? props.inputDraft : internalInputText.value),
	set: (value) => {
		if (props.inputDraft !== undefined) {
			emit('update:inputDraft', value);
		} else {
			internalInputText.value = value;
		}
	},
});
const hasDraft = computed(
	() => inputText.value.trim().length > 0 || attachedFiles.value.length > 0,
);
const isPreparingToSend = ref(false);
const isScheduleTestNoticeDismissed = useLocalStorage(
	() => LOCAL_STORAGE_AGENT_SCHEDULE_TEST_NOTICE_DISMISSED(usersStore.currentUserId ?? ''),
	false,
	{ writeDefaults: false },
);
/** A schedule test runs once, like the scheduled run, so its session takes no typed input. */
const isInputLocked = computed(() => props.disabled || !!sessionTestTaskId.value);
function runScheduleTestAgain() {
	if (sessionTestTaskId.value) emit('schedule-test-run-again', sessionTestTaskId.value);
}
/**
 * The composer takes no input while the host disables it, a send starts, or a
 * queued message moves back into it.
 */
const isComposerBlocked = computed(
	() => isInputLocked.value || isPreparingToSend.value || !!editingQueueId.value,
);
let disposed = false;
let queuedExternalMessage: string | undefined;
let submittingQueuedExternalMessage = false;
// The bubble a hand-off installed before it was sent. Its own `onSubmit` takes it.
let handoffPreview: ChatMessage | undefined;
// Files a hand-off staged into `attachedFiles`, tracked so an abandoned hand-off
// can drop only its own files and leave the user's own picks alone.
let externalAttachedFiles: File[] = [];
// The client context a hand-off sends with its own message only, on top of the `clientContext` prop.
let externalClientContext: Record<string, unknown> | undefined;
// The schedule a hand-off tests. It goes with the hand-off's own message only.
let externalScheduleTest: AgentScheduleTest | undefined;

type SubmitResult = 'sent' | 'busy' | 'rejected';

const RUNTIME_ISSUE_PATH_PREFIXES = [
	{ prefix: 'tools.', key: 'agents.chat.misconfigured.missing.tools' },
	{ prefix: 'mcpServers.', key: 'agents.chat.misconfigured.missing.mcpServers' },
	{ prefix: 'subAgents.agents.', key: 'agents.chat.misconfigured.missing.subAgents.agents' },
] as const;

function humaniseMissingField(field: string): string {
	if (field.startsWith('skill:')) {
		return locale.baseText('agents.chat.misconfigured.missing.skill', {
			interpolate: { id: field.slice('skill:'.length) },
		});
	}
	const exactKey = `agents.chat.misconfigured.missing.${field}`;
	const exactTranslation = locale.baseText(exactKey as never);
	if (exactTranslation !== exactKey) {
		return exactTranslation;
	}
	for (const { prefix, key } of RUNTIME_ISSUE_PATH_PREFIXES) {
		if (field.startsWith(prefix)) {
			return locale.baseText(key);
		}
	}
	return field;
}

const missingFields = computed(() => {
	if (!fatalError.value) return '';
	return fatalError.value.missing.map(humaniseMissingField).join(', ');
});

/**
 * Only the last turn can hold the input. A parked run is always the tail of the
 * transcript, so anything after it — a resumed answer, a later turn — means that
 * suspension is history. Reading the tail rather than the first open card
 * anywhere keeps one abandoned card from wedging the chat for good, and keeps it
 * from hiding a real question on the current turn.
 */
const openInteractive = computed(() => findTailOpenInteractive(messages.value));
const hasOpenInteraction = computed(() => openInteractive.value !== undefined);
const hasOpenApproval = computed(() => openInteractive.value?.toolName === APPROVAL_TOOL_NAME);
// A waiting card is an interactive the user can act on, but never a question:
// its resume arrives from the workflow, so typing must not cancel and steer it.
const hasOpenWaitCard = computed(() => openInteractive.value?.toolName === WAIT_TOOL_NAME);
const hasOpenInteractiveQuestion = computed(
	() => hasOpenInteraction.value && !hasOpenApproval.value && !hasOpenWaitCard.value,
);
// The host does not let a send steer an open card, so the user must answer or skip it.
const isWaitingOnOpenCard = computed(
	() => !props.steerOpenCards && hasOpenInteractiveQuestion.value,
);

const hasOpenSuspension = computed(
	() =>
		messages.value[messages.value.length - 1]?.toolCalls?.some(
			(toolCall) => toolCall.state === TOOL_CALL_STATE.SUSPENDED && toolCall.runId,
		) ?? false,
);
// Cap stops block Send: only a saved cap change resolves them. A credits stop
// does not — the wallet tops up outside this flow, and polling it would add a
// wallet read the gateway already does on the retry. Send again: a topped-up
// wallet runs, an empty one stops again with a fresh notice.
const hasBudgetStop = computed(() =>
	messages.value.some((message) =>
		message.budgetNotices?.some(
			(notice) => notice.code !== 'budget.credits' && isBudgetStopCode(notice.code),
		),
	),
);
const canIncreaseBudget = computed(() => props.increaseBudget !== undefined);
const budgetIncreasePending = ref(false);
const isRetrying = ref(false);
// A send starts a turn before the stream opens: while the host saves, and while the request is in flight.
const isReplyStarting = computed(() => isPreparingToSend.value || isSubmitting.value);
const isSubmissionBlocked = computed(
	() =>
		removingAttachments.value.size > 0 ||
		isRetrying.value ||
		!!editingQueueId.value ||
		isPreparingToSend.value ||
		isSubmitting.value ||
		isLoadingHistory.value ||
		hasBudgetStop.value,
);
const retryMessageId = computed(() => {
	// A schedule test takes no follow-up. Run again repeats it.
	if (sessionTestTaskId.value || !isRetryableChatError(messages.value.at(-1))) return undefined;
	return messages.value.findLast((message) => message.role === CHAT_MESSAGE_ROLE.USER)?.id;
});
const retryDisabled = computed(
	() =>
		isSubmissionBlocked.value ||
		hasDraft.value ||
		showStop.value ||
		queuedMessages.value.length > 0,
);

async function retryMessage(messageId: string) {
	if (retryDisabled.value || retryMessageId.value !== messageId) return;
	const message = messages.value.find((entry) => entry.id === messageId);
	if (!message) return;
	const target = {
		projectId: props.projectId,
		agentId: props.agentId,
		continueSessionId: props.continueSessionId,
	};
	const isCurrentTarget = () =>
		!disposed &&
		target.projectId === props.projectId &&
		target.agentId === props.agentId &&
		target.continueSessionId === props.continueSessionId;
	isRetrying.value = true;
	try {
		const files = await Promise.all((message.attachments ?? []).map(loadChatAttachmentFile));
		if (!isCurrentTarget() || hasDraft.value || retryMessageId.value !== messageId) return;
		isRetrying.value = false;
		if (retryDisabled.value) return;
		inputText.value = message.content;
		attachedFiles.value = files;
		await submitDraft(message.content.trim(), files);
	} catch (error) {
		if (isCurrentTarget()) toast.showError(error, locale.baseText('agents.chat.retry.error'));
	} finally {
		isRetrying.value = false;
	}
}

// Tools still pending/running after the stream ended (desync): the backend
// finished but their terminal events never arrived. Surfacing Stop here lets
// the user clear the stale pulsing state without reloading the chat.
const hasInFlightToolCalls = computed(() =>
	messages.value.some((message) =>
		message.toolCalls?.some(
			(toolCall) =>
				toolCall.state === TOOL_CALL_STATE.PENDING || toolCall.state === TOOL_CALL_STATE.RUNNING,
		),
	),
);
const showStop = computed(
	() =>
		// A locked session takes no typed input, so leftover draft text cannot hide Stop.
		(!hasDraft.value || isInputLocked.value) &&
		!isLoadingHistory.value &&
		(isStreaming.value ||
			isCancelling.value ||
			hasOpenInteraction.value ||
			hasOpenSuspension.value ||
			hasInFlightToolCalls.value),
);

const chatPlaceholder = computed(() => {
	// The schedule test notice explains the lock. A placeholder would invite typing.
	if (sessionTestTaskId.value) return '';

	if (queuedMessages.value.length > 0) {
		return locale.baseText(
			isMacOs
				? 'agents.chat.input.placeholder.withQueue.mac'
				: 'agents.chat.input.placeholder.withQueue.other',
		);
	}

	if (props.placeholder) return props.placeholder;

	const agentName = props.agentConfig?.name?.trim();
	return agentName
		? locale.baseText('agents.chat.input.placeholder.withAgent', {
				interpolate: { agentName },
			})
		: locale.baseText('agents.chat.input.placeholder');
});

/**
 * Installs the first-message bubble and returns it. Returns undefined when a bubble
 * already shows: a second send before the first run starts must not replace it.
 */
function previewFirstMessage(text: string, files: File[] = []): ChatMessage | undefined {
	if (!props.centerEmptyState || messages.value.length > 0 || firstMessagePreview.value) {
		return undefined;
	}
	firstMessagePreview.value = {
		id: 'first-message-preview',
		role: 'user',
		content: text,
		status: 'success',
		createdAt: Date.now(),
		attachments: files.map((file) => ({
			fileName: file.name,
			mimeType: resolveFileMimeType(file.name, file.type) || 'application/octet-stream',
			sizeBytes: file.size,
			file,
		})),
	};
	previewQueueId.value = undefined;
	return firstMessagePreview.value;
}
watch([() => messages.value.length, fatalError], ([count, error]) => {
	if (count > 0 || error) firstMessagePreview.value = undefined;
});
const displayedMessages = computed(() =>
	isPreviewingFirstMessage.value && firstMessagePreview.value
		? [firstMessagePreview.value]
		: messages.value,
);
const displayedMessagingState = computed(() =>
	isPreviewingFirstMessage.value ? 'waitingFirstChunk' : messagingState.value,
);

// A new n8n Chat has no history, so its first load does not hide the empty state.
// No hand-off waits behind the load either: this page shows one as a bubble at once.
const isLoadingNewChat = computed(
	() => props.centerEmptyState && props.newSession && isLoadingHistory.value,
);
const isCenteredEmpty = computed(
	() =>
		props.centerEmptyState &&
		props.newSession &&
		displayedMessages.value.length === 0 &&
		(!isStreaming.value || isLoadingNewChat.value),
);

/** The input renders under the centered empty state or in the scroll area overlay. Only one copy is mounted. */
const [DefineInput, ReuseInput] = createReusableTemplate();

const scrollArea = useTemplateRef<ChatScrollAreaExposed & ComponentPublicInstance>('scrollArea');
const composerHeader = useTemplateRef<HTMLElement>('composerHeader');
const scrollAreaStyle = useScrollButtonBesideHeader(scrollArea, composerHeader);

/** The user wants to see the reply to their own message, so follow it even after a scroll up. */
watch(
	[() => displayedMessages.value.length, () => displayedMessages.value.at(-1)?.id],
	([length, lastId], [previousLength, previousLastId]) => {
		if (length <= (previousLength ?? 0)) return;
		/** Older messages loaded above the last one. The last message did not change. */
		if (previousLength && lastId === previousLastId) return;
		if (displayedMessages.value[length - 1]?.role !== CHAT_MESSAGE_ROLE.USER) return;
		scrollArea.value?.scrollToBottom();
	},
	{ flush: 'post' },
);

const isLoadingOlderMessages = ref(false);
/** Stops a failed load from retrying in a loop. The retry button allows a new try. */
const loadOlderMessagesFailed = ref(false);

/** Loads the next older page when the scroll area reaches the top. */
async function onLoadOlderMessages() {
	if (!hasOlderMessages.value || isLoadingOlderMessages.value || loadOlderMessagesFailed.value) {
		return;
	}
	isLoadingOlderMessages.value = true;
	try {
		await loadOlderMessages();
	} catch {
		loadOlderMessagesFailed.value = true;
	} finally {
		isLoadingOlderMessages.value = false;
	}
}

/** A new thread starts without the failure of the previous one. */
watch(
	() => props.continueSessionId,
	() => {
		loadOlderMessagesFailed.value = false;
	},
);

function onRetryLoadOlderMessages() {
	loadOlderMessagesFailed.value = false;
	void onLoadOlderMessages();
}

/**
 * The scroll area stays mounted when the chat changes. Jump to the bottom so
 * the scroll state of the previous chat does not apply to the new one.
 */
watch(
	[() => props.projectId, () => props.agentId, () => props.continueSessionId],
	() => scrollArea.value?.scrollToBottom(),
	{ flush: 'post' },
);

function composerElement(): Element | undefined {
	const composer: unknown = chatInput.value?.$el;
	return composer instanceof Element ? composer : undefined;
}

function slideComposerFrom(fromTop: number) {
	const composer = composerElement();
	if (typeof composer?.animate !== 'function') return;
	if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
	const offset = fromTop - composer.getBoundingClientRect().top;
	if (offset === 0) return;
	const styles = getComputedStyle(composer);
	composer.animate([{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }], {
		duration: Number.parseFloat(styles.getPropertyValue('--duration--snappy')) || 200,
		easing: styles.getPropertyValue('--easing--ease-out').trim() || 'ease-out',
	});
}

/**
 * The first send moves the composer from the centered empty state into the
 * scroll area, which mounts a new input. The `pre` flush reads the old input
 * before it unmounts, so the new input keeps focus and can slide from there.
 */
watch(
	isCenteredEmpty,
	async (centered, wasCentered) => {
		if (centered || !wasCentered) return;
		const composer = composerElement();
		if (!composer) return;
		const hadFocus = composer.contains(document.activeElement);
		const fromTop = composer.getBoundingClientRect().top;
		await nextTick();
		if (disposed) return;
		if (hadFocus) focusInput({ preventScroll: true });
		if (props.animateComposerMove) slideComposerFrom(fromTop);
	},
	{ flush: 'pre' },
);

watch(isStreaming, (v) => emit('update:streaming', v), { immediate: true });

// Only the builder test chat shows the card. The credits stop notice already
// covers an empty balance, so the card only warns early.
const lowBalanceChatKey = () => props.continueSessionId ?? `new:${props.agentId}`;
const lowBalanceNudge = useLowBalanceChatNudge('agent_chat', {
	includeEmpty: false,
	currentChatKey: lowBalanceChatKey,
});
const lowBalanceCard = computed(() =>
	props.channel === 'chat' ? lowBalanceNudge.nudge.value : undefined,
);
// Loading a chat's history also turns streaming on and off. So only a chat in which
// the server accepted a message from this panel gets the check after a stream ends.
type LowBalanceReplyChat = { agentId: string; sessionId?: string };
let openChatHasAcceptedMessage = false;
function isOpenChat(chat: LowBalanceReplyChat) {
	if (chat.agentId !== props.agentId) return false;
	return chat.sessionId === undefined || chat.sessionId === props.continueSessionId;
}
watch(
	() => [props.agentId, props.continueSessionId] as const,
	([agentId], [previousAgentId, previousSessionId]) => {
		// A new chat gets its session id from its first message. It stays the same chat.
		if (agentId === previousAgentId && previousSessionId === undefined) return;
		openChatHasAcceptedMessage = false;
	},
);
watch(isStreaming, (streaming, wasStreaming) => {
	if (streaming || !wasStreaming || props.channel !== 'chat') return;
	if (!openChatHasAcceptedMessage) return;
	void lowBalanceNudge.checkAfterReply({
		chatKey: lowBalanceChatKey(),
		usesGatewayCredits: props.agentConfig?.credential === AI_GATEWAY_MANAGED_TAG,
	});
});
watch(
	() => messages.value.find((message) => message.role === CHAT_MESSAGE_ROLE.USER)?.content,
	(text) => emit('first-user-message', text),
	{ immediate: true },
);
watch(isSubmissionBlocked, (blocked) => {
	if (!blocked) void submitQueuedExternalMessage();
});
watch(
	() => props.visible,
	(visible) => {
		if (visible) refresh();
	},
);

watch(
	() => [props.projectId, props.agentId, props.continueSessionId],
	() => {
		queuedExternalMessage = undefined;
		externalClientContext = undefined;
		externalScheduleTest = undefined;
		handoffPreview = undefined;
		editingQueueId.value = undefined;
		queueExpanded.value = false;
		queueOrder.value = undefined;
		firstMessagePreview.value = undefined;
		// A blocked hand-off's own files must not ride out with the next message to
		// the new target; a file the user picked themselves stays.
		if (externalAttachedFiles.length) {
			attachedFiles.value = attachedFiles.value.filter(
				(file) => !externalAttachedFiles.includes(file),
			);
			externalAttachedFiles = [];
		}
	},
);

function consumeQueuedExternalMessage(message: string) {
	if (queuedExternalMessage !== message) return;
	queuedExternalMessage = undefined;
	externalClientContext = undefined;
	externalScheduleTest = undefined;
	emit('initial-consumed');
}

/**
 * Call this when a message is accepted, on both the normal send path and the
 * cancel-and-steer path (answering an open question card). It is the single
 * place that needs to track a send on the n8n Chat channel.
 */
function trackSentToN8nChat(hadNoMessagesBeforeSend: boolean) {
	if (props.channel !== 'n8n-chat' || !props.continueSessionId) return;
	agentTelemetry.trackSentMessageToN8nChatAgent({
		agentId: props.agentId,
		threadId: props.continueSessionId,
		isNewThread: hadNoMessagesBeforeSend,
	});
}

async function onSubmit(): Promise<SubmitResult> {
	return await submitDraft(inputText.value.trim(), [...attachedFiles.value]);
}

function emitMessageSending(message: {
	text: string;
	files: File[];
	clientContext?: Record<string, unknown>;
}) {
	emit('message-sending', {
		...message,
		isFirstMessage: !messages.value.some((entry) => entry.role === 'user'),
	});
}

/** Returns a check that is true while the panel still shows the chat it showed at the call. */
function captureTarget(): () => boolean {
	const target = {
		projectId: props.projectId,
		agentId: props.agentId,
		continueSessionId: props.continueSessionId,
	};
	return () =>
		!disposed &&
		props.projectId === target.projectId &&
		props.agentId === target.agentId &&
		props.continueSessionId === target.continueSessionId;
}

function shouldClearSubmittedDraft(text: string, staleControlledDraft?: string): boolean {
	if (inputText.value.trim() === text) return true;
	return staleControlledDraft !== undefined && inputText.value === staleControlledDraft;
}

async function submitDraft(
	text: string,
	files: File[],
	options: { staleControlledDraft?: string; fromQueuedMessage?: true } = {},
): Promise<SubmitResult> {
	if (!text && files.length === 0) return 'rejected';
	if (isSubmissionBlocked.value) return 'busy';
	// The open card takes its answer on the card only. A host send, such as a
	// suggestion, stays as the user's draft.
	if (isWaitingOnOpenCard.value) return 'busy';
	// Taken before any await, so a user send made while this hand-off runs cannot claim it.
	const ownedHandoffPreview = options.fromQueuedMessage ? handoffPreview : undefined;
	if (ownedHandoffPreview) handoffPreview = undefined;
	const ownedClientContext = options.fromQueuedMessage ? externalClientContext : undefined;
	const ownedScheduleTest = options.fromQueuedMessage ? externalScheduleTest : undefined;
	const hadNoMessagesBeforeSend = messages.value.length === 0;
	const isCurrentTarget = captureTarget();

	if (hasOpenInteractiveQuestion.value) {
		if (!text) return 'rejected';
		// Steering sends the text without the files or the client context.
		emitMessageSending({ text, files: [] });
		const result = await cancelAndSteer(text, () => {
			if (!isCurrentTarget()) return;
			if (shouldClearSubmittedDraft(text, options.staleControlledDraft)) inputText.value = '';
			consumeQueuedExternalMessage(text);
			trackSentToN8nChat(hadNoMessagesBeforeSend);
		});
		return result === 'busy' ? 'busy' : 'sent';
	}

	return await sendRequest({
		text,
		files,
		fromComposer: true,
		...options,
		handoffPreview: ownedHandoffPreview,
		clientContext: ownedClientContext,
		scheduleTest: ownedScheduleTest,
	});
}

interface SendRequest {
	text: string;
	files: File[];
	/**
	 * The composer holds the message: its staged chips go with it, and an accepted
	 * send clears the composer. A host send leaves the composer to the user.
	 */
	fromComposer: boolean;
	/** The panel submits a queued handoff. A retry from the composer has its own request. */
	fromQueuedMessage?: true;
	/** Controlled draft value before handoff, so an un-flushed `v-model` echo still clears. */
	staleControlledDraft?: string;
	/** The bubble a hand-off installed before it was sent. */
	handoffPreview?: ChatMessage;
	/** Sent with this message only, on top of the `clientContext` prop. */
	clientContext?: Record<string, unknown>;
	/** The schedule that this message tests. */
	scheduleTest?: AgentScheduleTest;
}

async function sendRequest(request: SendRequest): Promise<SubmitResult> {
	const {
		text,
		files,
		fromComposer,
		staleControlledDraft,
		handoffPreview: ownedHandoffPreview,
		clientContext: ownedClientContext,
		scheduleTest,
	} = request;
	const hadNoMessagesBeforeSend = messages.value.length === 0;
	const isCurrentTarget = captureTarget();

	isPreparingToSend.value = true;
	try {
		let notifyHostOnAcceptance: (() => void) | undefined;
		try {
			await props.beforeSend?.({
				text,
				isFirstMessage: !messages.value.some((entry) => entry.role === 'user'),
				...(request.fromQueuedMessage && { fromQueuedMessage: request.fromQueuedMessage }),
				onAccepted: (callback) => {
					notifyHostOnAcceptance = callback;
				},
			});
		} catch {
			return 'rejected';
		}
		if (!isCurrentTarget()) return 'rejected';

		// The preview chat metric counts only builder test messages; n8n Chat sends have
		// their own event (`trackSentToN8nChat`).
		const fingerprint =
			props.channel === 'chat'
				? await buildAgentConfigFingerprint(props.agentConfig, props.connectedTriggers)
				: undefined;
		if (!isCurrentTarget()) return 'rejected';

		const installedPreview = previewFirstMessage(text, files) ?? ownedHandoffPreview;
		let accepted = false;
		// Build the client context after `beforeSend`, so it reflects the host state at
		// send time. The staged chip patches go on top of it.
		const sentAttachments = fromComposer ? [...composerAttachments.value] : [];
		const hostClientContext = props.clientContext?.({ text });
		const clientContext = mergeClientContextPatches(
			sentAttachments,
			ownedClientContext ? { ...hostClientContext, ...ownedClientContext } : hostClientContext,
		);
		const sentFiles = files.length > 0 ? files : undefined;
		const sentChat = { agentId: props.agentId, sessionId: props.continueSessionId };
		const onAccepted = (queueId?: string) => {
			// Admission belongs to the originating request, even if its panel has since changed.
			if (!accepted) notifyHostOnAcceptance?.();
			accepted = true;
			if (isOpenChat(sentChat)) openChatHasAcceptedMessage = true;
			if (!isCurrentTarget()) return;
			// The retry is the wallet re-check: drop the stale credits stop. A
			// wallet still empty stops this run with a fresh notice.
			clearBudgetNotices(new Set(['budget.credits']));
			emit('message-accepted', { text, files, clientContext });
			if (installedPreview && firstMessagePreview.value === installedPreview) {
				previewQueueId.value = queueId;
			}
			if (fingerprint) {
				agentTelemetry.trackSubmittedMessage({
					agentId: props.agentId,
					status: props.agentStatus,
					agentConfig: fingerprint,
					chatMode: props.chatMode,
				});
			}
			queueExpanded.value = false;
			trackSentToN8nChat(hadNoMessagesBeforeSend);
			if (!fromComposer) return;
			if (shouldClearSubmittedDraft(text, staleControlledDraft)) inputText.value = '';
			attachedFiles.value = attachedFiles.value.filter((file) => !files.includes(file));
			composerAttachments.value = composerAttachments.value.filter(
				(attachment) => !sentAttachments.includes(attachment),
			);
			externalAttachedFiles = [];
			consumeQueuedExternalMessage(text);
		};
		emitMessageSending({ text, files, clientContext });
		// A host send tells the stream that its text is not in the composer.
		const sending = fromComposer
			? sendMessage(text, sentFiles, onAccepted, clientContext, scheduleTest)
			: sendMessage(text, sentFiles, onAccepted, clientContext, scheduleTest, false);
		isPreparingToSend.value = false;
		const result = await sending;
		// A send the server never accepted (busy, failed, lost) won't bring the real
		// messages that replace the preview, so drop it here -- but only while this
		// send's own preview is still the one showing. A newer hand-off's own preview
		// must survive this one settling late.
		if (!accepted && firstMessagePreview.value === installedPreview) {
			firstMessagePreview.value = undefined;
		}
		if (result === 'busy') return 'busy';
		return 'sent';
	} finally {
		isPreparingToSend.value = false;
	}
}

/**
 * Drops the stop notices a persisted cap change resolves. Call only after the
 * new cap is saved: a failed or skipped save must keep the stop card up and
 * Send blocked, because the next run would stop against the old cap again.
 */
function clearBudgetStops(fields: BudgetAmountField[]) {
	clearBudgetNotices(new Set(fields.flatMap(budgetNoticeCodesForField)));
}

async function onIncreaseBudget(payload: { field: BudgetAmountField; amount: number }) {
	if (!props.increaseBudget || budgetIncreasePending.value) return;
	// The save outlives this panel. A session switch reuses the instance, and
	// clearing then would drop the new session's stop and unblock its Send.
	const target = {
		projectId: props.projectId,
		agentId: props.agentId,
		continueSessionId: props.continueSessionId,
	};
	budgetIncreasePending.value = true;
	try {
		const saved = await props.increaseBudget(payload);
		const stillCurrent =
			!disposed &&
			props.projectId === target.projectId &&
			props.agentId === target.agentId &&
			props.continueSessionId === target.continueSessionId;
		if (!saved || !stillCurrent) return;
		clearBudgetStops([payload.field]);
	} finally {
		budgetIncreasePending.value = false;
	}
}

/**
 * Sends a host message without the composer: the user's draft, files, and staged
 * chips stay where they are. Unlike `sendMessageFromOutside`, a blocked send is
 * not queued and does not cancel an open card; it returns `'busy'` instead.
 */
async function sendHostMessage(
	text: string,
	clientContext?: Record<string, unknown>,
): Promise<SubmitResult> {
	if (!text) return 'rejected';
	if (isSubmissionBlocked.value || hasOpenInteraction.value) return 'busy';
	return await sendRequest({ text, files: [], fromComposer: false, clientContext });
}

function sendMessageFromOutside(
	message: string,
	files?: File[],
	clientContext?: Record<string, unknown>,
	scheduleTest?: AgentScheduleTest,
) {
	queuedExternalMessage = message;
	externalAttachedFiles = files ?? [];
	externalClientContext = clientContext;
	externalScheduleTest = scheduleTest;
	// Staged as the composer's own attachments, with the same count and size checks
	// as a picked file: `onSubmit` reads `attachedFiles`, so they ride along with
	// every retry `submitQueuedExternalMessage` makes while blocked.
	if (files?.length) stageFiles(files);
	handoffPreview = previewFirstMessage(message, attachedFiles.value);
	// A previewed message already shows as a bubble; `submitQueuedExternalMessage` fills
	// the composer itself right before it submits.
	if (!firstMessagePreview.value) inputText.value = message;
	void submitQueuedExternalMessage();
}

async function submitQueuedExternalMessage() {
	const message = queuedExternalMessage;
	// An empty text is still a send when files are staged with it.
	if (message === undefined || submittingQueuedExternalMessage || isSubmissionBlocked.value) return;

	const isCurrentTarget = captureTarget();
	submittingQueuedExternalMessage = true;
	let result: SubmitResult = 'rejected';
	const wroteDraft = !handoffPreview;
	const staleControlledDraft =
		wroteDraft && props.inputDraft !== undefined ? inputText.value : undefined;
	try {
		if (wroteDraft) inputText.value = message;
		result = await submitDraft(message.trim(), [...attachedFiles.value], {
			fromQueuedMessage: true,
			staleControlledDraft,
		});
	} finally {
		submittingQueuedExternalMessage = false;
	}

	// The chat does not retry a busy send either, so its text becomes the user's draft.
	if ((result === 'rejected' || result === 'busy') && queuedExternalMessage === message) {
		queuedExternalMessage = undefined;
		// The draft is the user's now, so the hand-off's context does not go with it.
		externalClientContext = undefined;
		externalScheduleTest = undefined;
		firstMessagePreview.value = undefined;
		// The files stay in the composer as the user's draft now.
		externalAttachedFiles = [];
		if (!wroteDraft && isCurrentTarget() && !inputText.value.trim()) {
			inputText.value = message;
		}
	}
	if (
		queuedExternalMessage !== undefined &&
		queuedExternalMessage !== message &&
		!isSubmissionBlocked.value
	) {
		await nextTick();
		void submitQueuedExternalMessage();
	}
}

/** The whole conversation, also the older turns that the chat did not load. */
async function getConversationMarkdown(): Promise<string> {
	return (await getFullHistory())
		.filter((message) => message.content.trim().length > 0)
		.map((message) => {
			const speaker = message.role === CHAT_MESSAGE_ROLE.USER ? 'User' : 'Agent';
			return `**${speaker}:**\n\n${message.content.trim()}`;
		})
		.join('\n\n---\n\n');
}

/** True when the composer has text, staged files or staged chips. */
function isDirty(): boolean {
	return hasDraft.value || composerAttachments.value.length > 0;
}

watch(isDirty, (hasContent) => emit('content-change', hasContent), { immediate: true });
watch(
	() => inputText.value.trim() === '',
	(isEmpty) => {
		if (isEmpty) emit('draft-cleared');
	},
);

/** Puts text into the composer without sending it. */
function setDraft(text: string) {
	inputText.value = text;
}

/** Clears the composer only while it still holds this text, so the user's edits stay. */
function clearDraftIfMatches(text: string) {
	if (inputText.value === text) inputText.value = '';
}

function openFilePicker() {
	chatInput.value?.openFilePicker();
}

/** Returns the mounted editor element, for example to anchor a picker. */
function getInputElement(): HTMLElement | undefined {
	return chatInput.value?.getEditorElement();
}

/** The token commands of the mounted composer. */
function getTokenEditor() {
	return chatInput.value?.getTokenEditor();
}

/**
 * Inserts text at the composer caret and replaces the selected text. Without a
 * mounted composer, appends the text to the draft.
 */
async function insertText(text: string) {
	const tokenEditor = getTokenEditor();
	if (tokenEditor) {
		tokenEditor.insertText(text);
		return;
	}
	const current = inputText.value;
	const element = chatInput.value?.getInputElement();
	const start = element ? Math.min(element.selectionStart, current.length) : current.length;
	const end = element ? Math.min(Math.max(element.selectionEnd, start), current.length) : start;
	inputText.value = current.slice(0, start) + text + current.slice(end);
	await nextTick();
	const caret = start + text.length;
	const updated = chatInput.value?.getInputElement();
	if (!updated) return;
	updated.focus();
	updated.setSelectionRange(caret, caret);
}

/**
 * Stages a host chip in the composer. `clientContextPatch` goes with the next
 * message that the server accepts, then the chip is removed. Answers to an
 * open card do not send it. Chips belong to the draft: like the composer text,
 * they stay when the session changes. Remove a chip that belongs to one session.
 */
function addComposerAttachment(
	chip: AgentChatComposerChip,
	clientContextPatch?: Record<string, unknown>,
) {
	const attachment: AgentChatComposerAttachment = { chip, clientContextPatch };
	const index = composerAttachments.value.findIndex((item) => item.chip.id === chip.id);
	if (index === -1) {
		composerAttachments.value = [...composerAttachments.value, attachment];
		return;
	}
	composerAttachments.value = composerAttachments.value.map((item, itemIndex) =>
		itemIndex === index ? attachment : item,
	);
}

function removeComposerAttachment(id: string) {
	composerAttachments.value = composerAttachments.value.filter((item) => item.chip.id !== id);
}

function handleChipRemove(id: string) {
	removeComposerAttachment(id);
	emit('composer-attachment-removed', id);
}

const safeTestingFlag = useAgentSafeTestingFlag();
const isSafeTestingEnabled = computed(() => props.channel === 'chat' && safeTestingFlag.value);
const testRunConfigKey = computed(() => {
	if (!isSafeTestingEnabled.value || !props.agentConfig) return '';
	return JSON.stringify({
		tools: props.agentConfig.tools ?? [],
		mcpServers: props.agentConfig.mcpServers ?? [],
		webSearch: props.agentConfig.config?.webSearch?.enabled ?? false,
		// A tool that the model of the agent simulates needs a model and a credential.
		model: props.agentConfig.model,
		credential: props.agentConfig.credential,
	});
});
const {
	tools: testRunTools,
	backend: testRunBackend,
	refresh: refreshTestRunTools,
} = useAgentTestRunTools({
	projectId: toRef(props, 'projectId'),
	agentId: toRef(props, 'agentId'),
	enabled: isSafeTestingEnabled,
	configKey: testRunConfigKey,
});
const isResettingTestRun = ref(false);
let testRunResetRequest = 0;

// A reset in flight on one chat must not keep the button busy on another.
watch(
	() => [props.projectId, props.agentId, props.continueSessionId],
	() => {
		testRunResetRequest++;
		isResettingTestRun.value = false;
	},
);

const mayUseAgentModel = computed(() =>
	testRunTools.value.some((tool) => tool.testability === 'simulated' && tool.mayUseAgentModel),
);

async function onNewTestRun() {
	if (isResettingTestRun.value || isStreaming.value) return;
	isResettingTestRun.value = true;
	const request = ++testRunResetRequest;
	// The panel can move to another chat while the request runs.
	const target = {
		projectId: props.projectId,
		agentId: props.agentId,
		sessionId: props.continueSessionId,
	};
	const isCurrentTarget = () =>
		props.projectId === target.projectId &&
		props.agentId === target.agentId &&
		props.continueSessionId === target.sessionId;
	const hadMessages = messages.value.length > 0;
	try {
		// A simulated world belongs to a chat session, so a chat without one has no world.
		if (target.sessionId) {
			await resetAgentTestRun(
				rootStore.restApiContext,
				target.projectId,
				target.agentId,
				target.sessionId,
			);
			if (!isCurrentTarget()) return;
			emit('new-test-run');
		} else {
			// A failed clear shows its own error and starts no new test run.
			if (!(await clearHistory()) || !isCurrentTarget()) return;
		}
		agentTelemetry.trackStartedNewTestRun({ agentId: target.agentId, hadMessages });
		void refreshTestRunTools();
	} catch (error) {
		if (isCurrentTarget()) toast.showError(error, locale.baseText('agents.testRun.reset.error'));
	} finally {
		if (request === testRunResetRequest) isResettingTestRun.value = false;
	}
}
defineExpose({
	focusInput,
	getConversationMarkdown,
	sendMessageFromOutside,
	sendHostMessage,
	clearBudgetStops,
	isDirty,
	setDraft,
	clearDraftIfMatches,
	openFilePicker,
	getInputElement,
	getTokenEditor,
	insertText,
	addComposerAttachment,
	removeComposerAttachment,
	// Read-only views of the chat state, for hosts that derive their own UI from it.
	messages: readonly(messages),
	/** The chips staged with `addComposerAttachment`, until the message that sends them is accepted. */
	composerAttachments: readonly(composerAttachments),
	draftImageCount: computed(() => inlineImages().length),
	isStreaming: computed(() => isStreaming.value),
	/**
	 * A live stream delivers the events of the run. `isStreaming` is also true for a run
	 * that the chat follows only through history, for example after a reload.
	 */
	isStreamAttached: computed(() => isStreamAttached.value),
	/** A message is sent and the server has not started the reply yet. */
	isSubmitting: computed(() => isSubmitting.value),
	/** The chat waits for the user to answer a card, such as an approval or a question. A waiting card does not count, because the workflow resumes the run. */
	isAwaitingUserAnswer: computed(() => hasOpenInteraction.value && !hasOpenWaitCard.value),
	/** The composer text answers an open question card. That answer goes without the client context. */
	isAnsweringQuestion: computed(() => hasOpenInteractiveQuestion.value),
	/** The card that the chat waits on is an approval. */
	isAwaitingUserApproval: computed(() => hasOpenApproval.value),
	focusOpenInteraction,
	/** The chat shows a card that the run waits on, including a waiting card. */
	hasOpenInteraction: computed(() => hasOpenInteraction.value),
	/** The chat streams, cannot take a send, or waits for the user to answer a card. */
	isBusy: computed(
		() => isStreaming.value || isSubmissionBlocked.value || hasOpenInteraction.value,
	),
	isLoadingHistory: computed(() => isLoadingHistory.value),
	/** The background jobs of the thread. Empty while `backgroundJobsActive` is off. */
	backgroundJobs: computed(() => backgroundJobs.value),
});

onMounted(() => {
	void loadHistory();
});

onBeforeUnmount(() => {
	disposed = true;
	detachStream();
});
</script>

<template>
	<aside
		v-if="visible"
		:class="[
			mode === 'inline' ? $style.inlinePanel : $style.panel,
			{ [$style.centeredEmpty]: isCenteredEmpty },
		]"
	>
		<DefineInput>
			<div :class="$style.inputArea">
				<slot name="above-input" />
				<div
					v-if="showBackgroundJobs"
					ref="backgroundJobCard"
					:class="$style.backgroundJobs"
					data-testid="agent-background-jobs"
				>
					<N8nAiActivityStepGroup
						:key="continueSessionId"
						:label="backgroundTitle"
						full-width
						content-position="above"
					>
						<template #prefix>
							<N8nSpinner
								v-if="backgroundInProgress"
								type="dots"
								size="small"
								:class="$style.jobSpinner"
								aria-hidden="true"
							/>
							<N8nIcon v-else icon="circle" size="small" aria-hidden="true" />
						</template>
						<template #header-trailing>
							<span
								:class="$style.jobTimer"
								aria-live="off"
								data-testid="agent-background-jobs-timer"
								>{{ backgroundElapsed }}</span
							>
						</template>
						<div :class="$style.backgroundJobDetails">
							<ul :class="$style.backgroundJobList">
								<li v-for="job in backgroundJobRows" :key="job.id">
									<span
										role="img"
										:aria-label="job.indicator.label"
										:title="job.indicator.label"
										:class="[
											$style.jobStatus,
											{ [$style.jobWaiting]: job.indicator.icon === 'circle' },
										]"
										:data-status="job.status"
									>
										<N8nSpinner
											v-if="job.indicator.icon === 'loader-circle'"
											type="dots"
											size="small"
											:class="$style.jobSpinner"
										/>
										<N8nIcon v-else :icon="job.indicator.icon" size="small" />
									</span>
									<span :class="$style.jobLabel">{{ job.label }}</span>
									<N8nText
										v-if="job.stopping || job.stopped"
										:class="$style.jobProgress"
										size="small"
										color="text-light"
										aria-hidden="true"
									>
										{{ job.indicator.label }}
									</N8nText>
								</li>
							</ul>
							<div :class="$style.backgroundJobActions">
								<N8nLink
									v-if="continueSessionId && capabilities.traceLinks"
									:to="backgroundTraceRoute"
									theme="text"
									size="small"
									underline
									data-testid="agent-background-jobs-trace"
								>
									<span :class="$style.jobTraceLabel">
										<N8nIcon icon="arrow-right" size="small" aria-hidden="true" />
										{{ locale.baseText('agents.chat.backgroundTasks.viewTrace') }}
									</span>
								</N8nLink>
								<N8nButton
									v-if="canStopBackgroundJobs || tasksStopping"
									ref="backgroundJobStopButton"
									variant="ghost"
									size="small"
									:class="$style.jobStopButton"
									:disabled="stopDisabled"
									data-testid="agent-background-jobs-stop"
									@click="stopTasks"
								>
									<span :class="$style.jobTraceLabel">
										<N8nIcon icon="filled-square" size="small" aria-hidden="true" />
										{{ backgroundStopLabel }}
									</span>
								</N8nButton>
							</div>
						</div>
					</N8nAiActivityStepGroup>
				</div>
				<div
					v-if="showPendingWakeups"
					ref="pendingWakeupsCard"
					:class="$style.backgroundJobs"
					data-testid="agent-wakeup-timers"
				>
					<N8nAiActivityStepGroup
						:key="`wakeups-${continueSessionId}`"
						:label="wakeupTitle"
						full-width
						content-position="above"
					>
						<template #prefix>
							<N8nSpinner type="dots" size="small" :class="$style.jobSpinner" aria-hidden="true" />
						</template>
						<template #header-trailing>
							<span
								:class="$style.jobTimer"
								aria-live="off"
								data-testid="agent-wakeup-timers-countdown"
								>{{ wakeupCountdown }}</span
							>
						</template>
						<div :class="$style.backgroundJobDetails">
							<ul :class="$style.backgroundJobList">
								<li v-for="wakeup in wakeupRows" :key="wakeup.id">
									<span :class="$style.jobStatus" aria-hidden="true">
										<N8nSpinner type="dots" size="small" :class="$style.jobSpinner" />
									</span>
									<span :class="$style.jobLabel">{{ wakeup.reason }}</span>
									<N8nText
										:class="$style.jobProgress"
										size="small"
										color="text-light"
										aria-live="off"
									>
										{{
											wakeup.isNewSession
												? `${locale.baseText('agents.chat.wakeups.newSession')} · ${wakeup.countdown}`
												: wakeup.countdown
										}}
									</N8nText>
								</li>
							</ul>
							<div :class="$style.backgroundJobActions">
								<N8nLink
									v-if="continueSessionId && capabilities.traceLinks"
									:to="backgroundTraceRoute"
									theme="text"
									size="small"
									underline
									data-testid="agent-wakeup-timers-trace"
								>
									<span :class="$style.jobTraceLabel">
										<N8nIcon icon="arrow-right" size="small" aria-hidden="true" />
										{{ locale.baseText('agents.chat.backgroundTasks.viewTrace') }}
									</span>
								</N8nLink>
								<N8nButton
									ref="pendingWakeupsStopButton"
									variant="ghost"
									size="small"
									:class="$style.jobStopButton"
									:disabled="cancellingWakeups"
									data-testid="agent-wakeup-timers-stop"
									@click="cancelWakeups"
								>
									<span :class="$style.jobTraceLabel">
										<N8nIcon icon="filled-square" size="small" aria-hidden="true" />
										{{ wakeupStopLabel }}
									</span>
								</N8nButton>
							</div>
						</div>
					</N8nAiActivityStepGroup>
				</div>
				<div v-if="$slots['composer-header']" ref="composerHeader" :class="$style.composerHeader">
					<slot name="composer-header" />
				</div>
				<div v-if="hasDockedCard">
					<AgentChatPlan
						v-if="currentPlan && showPlanCard && planStopActive"
						v-model:expanded="planExpanded"
						:plan="currentPlan"
						:trace-route="
							continueSessionId && capabilities.traceLinks ? backgroundTraceRoute : undefined
						"
						v-bind="planCardProps"
						@stop="stopTasks"
					/>
					<!-- Approvals in Test Run follow the same card flow: resume keeps the thread's SimulationSession so approved calls stay simulated. -->
					<N8nScrollArea as-child edge-fade="y" max-height="60vh" :class="$style.approvalScroll">
						<div
							ref="approvalCards"
							:class="$style.approvalCards"
							data-testid="agent-chat-approvals"
						>
							<ToolApprovalCard
								v-if="pendingApproval"
								:key="pendingApproval.toolCallId"
								:input="pendingApproval.input"
								:agent-name="agentConfig?.name"
								:tools="agentConfig?.tools"
								@submit="
									resume({
										runId: pendingApproval.runId,
										toolCallId: pendingApproval.toolCallId,
										resumeData: $event,
									})
								"
							/>
							<InteractiveCard
								v-else-if="composerCard"
								:key="composerCard.toolCallId"
								:payload="composerCard"
								@submit="resumeComposerCard"
							/>
							<ToolApprovalCard
								v-else-if="backgroundApproval"
								:key="`${backgroundApproval.id}:${backgroundApproval.approval.toolCallId}`"
								:input="backgroundApproval.input"
								:task-title="backgroundApproval.title"
								:agent-name="agentConfig?.name"
								:tools="agentConfig?.tools"
								:disabled="pendingBackgroundResponses.has(backgroundApproval.approval.toolCallId)"
								@submit="respondToBackgroundApproval(backgroundApproval.approval, $event)"
							/>
						</div>
					</N8nScrollArea>
				</div>
				<slot v-else-if="$slots['composer-replacement']" name="composer-replacement" />
				<div v-else :class="$style.composer">
					<AgentScheduleTestNotice
						v-if="sessionTestTaskId && !isScheduleTestNoticeDismissed"
						:class="$style.scheduleTestNotice"
						:run-again-disabled-reason="scheduleTestDisabledReason"
						:run-again-validation-issues="scheduleTestValidationIssues"
						:run-again-loading="scheduleTestRunning"
						@run-again="runScheduleTestAgain"
						@chat="emit('schedule-test-chat')"
						@dismiss="isScheduleTestNoticeDismissed = true"
					/>
					<ChatInputBase
						ref="chatInput"
						v-model="inputText"
						:block-canvas-shortcuts="false"
						:placeholder="chatPlaceholder"
						:placeholder-preview="
							queuedMessages.length === 0 && !sessionTestTaskId
								? props.placeholderPreview
								: undefined
						"
						:composer-height="composerHeight"
						:max-length="maxLength"
						:tokens="composerTokens"
						:is-streaming="false"
						:show-stop-button="showStop"
						show-voice
						:show-attach="showAttach"
						:show-attach-button="false"
						:accepted-mime-types="acceptedMimeTypes"
						:can-submit="!isInputLocked && !isSubmissionBlocked && hasDraft"
						:disabled="isComposerBlocked"
						data-testid="chat-input"
						@submit="onSubmit"
						@stop="stopGenerating"
						@files-selected="handleFilesSelected"
						@files-rejected="handleFilesRejected"
						@token-query="(query, end) => emit('token-query', query, end)"
						@keydown="onChatInputKeydown"
					>
						<template #above>
							<ChatMessageQueue
								v-if="displayedQueueRows.length"
								:displayed-items="queueDisplayItems"
								:expanded="queueExpanded"
								:is-reordering="isReorderingQueue"
								:can-edit="!isInputLocked && !hasDraft && !isSubmissionBlocked"
								:steer-action="queueSteerAction"
								:can-steer="canSteer"
								:can-drag-queue-item="canDragQueueItem"
								:is-queue-item-busy="isDisplayedQueueItemBusy"
								:can-drop-queue-item="canDropQueueItem"
								@update:expanded="queueExpanded = $event"
								@drag-start="startQueueDrag"
								@drag-end="endQueueDrag"
								@steer="steerQueuedMessage"
								@edit="editQueuedMessage"
								@remove="removeQueuedMessage"
							/>
							<AgentChatPlan
								v-else-if="currentPlan && showPlanCard"
								v-model:expanded="planExpanded"
								v-bind="planCardProps"
								@stop="stopTasks"
								:key="`${agentId}:${continueSessionId ?? ''}:${currentPlan.planId}`"
								:plan="currentPlan"
								:trace-route="
									continueSessionId && capabilities.traceLinks ? backgroundTraceRoute : undefined
								"
							/>
						</template>
						<template v-if="hasAttachmentCards || $slots['composer-attachments']" #attachments>
							<div v-if="$slots['composer-attachments']" :class="$style.attachmentsStrip">
								<slot name="composer-attachments" />
							</div>
							<N8nAttachmentGroup
								v-if="hasAttachmentCards"
								ref="attachmentGroupRef"
								:class="$style.attachmentGroup"
							>
								<N8nAttachment
									v-for="chip in cardChips"
									:key="chip.id"
									:file-name="chip.label"
									:icon="chip.icon"
									:is-removable="true"
									data-test-id="agent-chat-composer-chip"
									@remove-start="removingAttachments.add(chip.id)"
									@remove="handleChipRemove(chip.id)"
									@remove-end="removingAttachments.delete(chip.id)"
								/>
								<N8nAttachment
									v-for="file in attachedFiles"
									:key="draftFileKey(file)"
									:file-name="file.name"
									:mime-type="file.type"
									:size-bytes="file.size"
									:src="previewUrl(file)"
									:is-removable="true"
									@remove-start="removingAttachments.add(file)"
									@remove="handleFileRemove(file)"
									@remove-end="removingAttachments.delete(file)"
								/>
							</N8nAttachmentGroup>
						</template>
						<template #footer-start>
							<N8nTooltip
								v-if="showAttach && showAttachButton"
								as-child
								:content="locale.baseText('chatInputBase.button.attach')"
								placement="top"
							>
								<N8nIconButton
									variant="ghost"
									:icon="attachButtonIcon"
									icon-size="large"
									:disabled="isComposerBlocked"
									focusable-when-disabled
									:aria-label="locale.baseText('chatInputBase.button.attach')"
									data-test-id="chat-input-attach-button"
									@click.stop="chatInput?.openFilePicker()"
								/>
							</N8nTooltip>
							<!-- A host menu such as the Assistant "+" menu replaces the attach button. -->
							<slot name="footer-start" :disabled="isComposerBlocked" />
						</template>
						<template v-if="$slots['composer-actions'] || isSafeTestingEnabled" #right-actions>
							<AgentNewTestRunButton
								v-if="isSafeTestingEnabled"
								:require-confirmation="displayedMessages.length > 0"
								:disabled="isStreaming"
								:busy="isResettingTestRun"
								@confirm="onNewTestRun"
							/>
							<slot name="composer-actions" />
						</template>
					</ChatInputBase>
					<slot name="input-footer" />
				</div>
				<slot name="composer-footer" />
			</div>
		</DefineInput>

		<N8nCallout v-if="fatalError" theme="danger" :class="$style.errorBanner" slim>
			<div :class="$style.errorBannerBody">
				<span :class="$style.errorBannerTitle">
					{{ locale.baseText('agents.chat.misconfigured.title') }}
				</span>
				<span v-if="missingFields" :class="$style.errorBannerDetail">
					{{ locale.baseText('agents.chat.misconfigured.issuesPrefix') }} {{ missingFields }}
				</span>
			</div>
			<template #trailingContent>
				<N8nTooltip :content="locale.baseText('agents.chat.misconfigured.dismiss')" placement="top">
					<N8nButton
						icon-only
						variant="ghost"
						size="xsmall"
						:aria-label="locale.baseText('agents.chat.misconfigured.dismiss')"
						@click="dismissFatalError"
					>
						<template #icon><N8nIcon icon="x" size="xsmall" aria-hidden="true" /></template>
					</N8nButton>
				</N8nTooltip>
			</template>
		</N8nCallout>

		<div
			v-for="(warning, index) in warnings"
			:key="`${warning.code ?? 'mcp'}-${index}`"
			:class="$style.warningBanner"
		>
			<N8nCallout theme="warning" slim :data-test-id="`agent-chat-warning-${index}`">
				<div :class="$style.warningBannerBody">
					<span :class="$style.warningBannerTitle">
						{{ locale.baseText('agents.chat.warning.mcp.title') }}
					</span>
					<span :class="$style.warningBannerDetail">{{
						warning.server
							? locale.baseText('agents.chat.warning.mcp.detail', {
									interpolate: { server: warning.server, error: warning.message },
								})
							: warning.message
					}}</span>
				</div>
				<template #trailingContent>
					<N8nTooltip :content="locale.baseText('agents.chat.warning.dismiss')" placement="top">
						<N8nButton
							icon-only
							variant="ghost"
							size="xsmall"
							:aria-label="locale.baseText('agents.chat.warning.dismiss')"
							@click="dismissWarning(index)"
						>
							<template #icon><N8nIcon icon="x" size="xsmall" aria-hidden="true" /></template>
						</N8nButton>
					</N8nTooltip>
				</template>
			</N8nCallout>
		</div>

		<div v-if="serverBusy" :class="$style.warningBanner">
			<AgentChatBusyNotice :notice="serverBusy" @dismiss="dismissServerBusy" />
		</div>

		<template v-if="isCenteredEmpty">
			<slot
				name="empty-state"
				:simulation-backend="testRunBackend"
				:may-use-agent-model="mayUseAgentModel"
			>
				<AgentChatEmptyState :agent-config="agentConfig" :icon="emptyStateIcon" />
			</slot>
			<div v-if="isSafeTestingEnabled && testRunTools.length > 0" :class="$style.testRunNotices">
				<AgentTestRunToolsNotice :tools="testRunTools" />
			</div>
			<ReuseInput />
		</template>
		<N8nChatScrollArea
			v-else
			ref="scrollArea"
			:class="$style.scrollArea"
			:style="scrollAreaStyle"
			:loading-older="isLoadingOlderMessages"
			@load-older="onLoadOlderMessages"
		>
			<template
				v-if="
					displayedMessages.length === 0 &&
					((!isStreaming && !isLoadingHistory) || isLoadingNewChat) &&
					!stopNotice &&
					!preparingSummary &&
					!summaryMissing &&
					!$slots['inline-offers']
				"
			>
				<div :class="isSafeTestingEnabled ? $style.testRunEmpty : $style.emptyPassthrough">
					<slot
						name="empty-state"
						:simulation-backend="testRunBackend"
						:may-use-agent-model="mayUseAgentModel"
					>
						<AgentChatEmptyState :agent-config="agentConfig" :icon="emptyStateIcon" />
					</slot>
					<div
						v-if="isSafeTestingEnabled && testRunTools.length > 0"
						:class="$style.testRunNotices"
					>
						<AgentTestRunToolsNotice :tools="testRunTools" />
					</div>
				</div>
			</template>
			<AgentChatMessageList
				v-else
				:messages="displayedMessages"
				:images-only="composerTokens.imagesOnly"
				:preparing-summary="preparingSummary"
				:summary-missing="summaryMissing"
				:messaging-state="displayedMessagingState"
				:project-id="projectId"
				:agent-id="agentId"
				:session-id="continueSessionId"
				:reply-end-key="lowBalanceCard ? 'low-balance' : undefined"
				:can-send-to-assistant="canSendToAssistant"
				:dismissed-fix-tool-call-ids="dismissedFixToolCallIds"
				:can-increase-budget="canIncreaseBudget"
				:budget-increase-pending="budgetIncreasePending"
				:retry-message-id="retryMessageId"
				:retry-disabled="retryDisabled"
				:loading-older-messages="isLoadingOlderMessages"
				:load-older-messages-failed="loadOlderMessagesFailed"
				:thinking-label="props.thinkingLabel"
				:stopped-label="props.stoppedLabel"
				:test-run="props.chatMode === 'test'"
				:docked-tool-call-id="composerCard?.toolCallId"
				:task-trace-route="
					continueSessionId && capabilities.traceLinks ? backgroundTraceRoute : undefined
				"
				@retry="retryMessage"
				@resume="resume"
				@send-to-assistant="emit('send-to-assistant', $event)"
				@open-build="emit('open-build')"
				@increase-budget="onIncreaseBudget"
				@retry-load-older="onRetryLoadOlderMessages"
			>
				<template v-if="$slots['message-actions']" #message-actions="actionProps">
					<slot name="message-actions" v-bind="actionProps" />
				</template>
				<template v-if="$slots['after-reply']" #after-reply="replyProps">
					<slot
						name="after-reply"
						v-bind="replyProps"
						:streaming="isReplyStarting || isStreaming"
					/>
				</template>
				<template
					v-if="$slots['user-message-references']"
					#user-message-references="referenceProps"
				>
					<slot name="user-message-references" v-bind="referenceProps" />
				</template>
				<!-- Host offers end the transcript, so they share its column and scroll with it. -->
				<template v-if="stopNotice || $slots['inline-offers']" #status>
					<AgentChatTaskStopNotice
						v-if="stopNotice"
						:status="stopNotice"
						:retry-disabled="stopDisabled"
						:trace-route="
							continueSessionId && capabilities.traceLinks ? backgroundTraceRoute : undefined
						"
						@retry="stopTasks"
					/>
					<slot name="inline-offers" />
				</template>
				<template v-if="lowBalanceCard" #reply-end>
					<LowBalanceChatCard
						:nudge="lowBalanceCard"
						subject="agent"
						source="agent_chat"
						@dismiss="lowBalanceNudge.dismiss"
					/>
				</template>
			</AgentChatMessageList>
			<template #input>
				<ReuseInput />
			</template>
		</N8nChatScrollArea>
	</aside>
</template>

<style lang="scss" module>
@use '@n8n/design-system/css/mixins/motion';

.panel {
	position: relative;
	width: 400px;
	min-width: 400px;
	border-left: var(--border);
	display: flex;
	flex-direction: column;
}

.inlinePanel {
	position: relative;
	flex: 1;
	min-height: 0;
	display: flex;
	flex-direction: column;
	min-width: 0;
}

.scrollArea {
	flex: 1;
	min-height: 0;
	// Centers the scroll button over the input, which a host panel can move.
	--n8n-chat-scroll-area--x-offset--end: var(--agent-chat-reserved-end, 0);
}

/* Without safe testing the wrapper adds no box, so the default empty state keeps its full height. */
.emptyPassthrough {
	display: contents;
}

/* Sizes the empty test run from the scroll area, so its starters sit by the composer. */
.scrollArea:has(.testRunEmpty) {
	container-type: size;
}

.testRunEmpty {
	display: flex;
	flex-direction: column;
	/* The scroll area adds two 1px sentinels around the content; without them the viewport overflows. */
	min-height: calc(100cqb - var(--chat--input--height, 0px) - 2px);

	.testRunNotices {
		margin-bottom: var(--spacing--xs);
	}
}

.centeredEmpty {
	justify-content: center;
}

.composer {
	display: flex;
	flex-direction: column;
}

.scheduleTestNotice {
	margin-bottom: var(--spacing--2xs);
}

/* As wide as its content, so the scroll-to-bottom button can share its line. */
.composerHeader {
	display: flex;
	align-self: flex-start;
}

.inputArea {
	flex-shrink: 0;
	padding: var(--agent-chat-input-padding, var(--spacing--xs) var(--spacing--sm));
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	// Same as the messages: centers in the space that a host panel leaves.
	width: calc(100% - var(--agent-chat-reserved-end, 0px));
	max-width: var(--agent-chat-max-width, 800px);
	margin: 0 auto;
	position: relative;
	left: calc(var(--agent-chat-reserved-end, 0px) / -2);
}

.backgroundJobs {
	min-width: 0;

	--n8n-ai-activity-step--height: auto;
	--n8n-ai-activity-step--min-height: var(--height--xl);
	--n8n-ai-activity-step--padding: var(--spacing--xs) var(--spacing--sm);
	--n8n-ai-activity-step--color: var(--text-color);
	background: var(--background--surface);
	box-shadow: var(--shadow--outline), var(--shadow--xs);
	border-radius: var(--radius--xs);
}

.backgroundJobDetails {
	display: flex;
	flex-direction: column;
	align-items: flex-start;
	gap: var(--spacing--xs);
	padding: var(--spacing--sm);
	border-bottom: var(--border);
	border-bottom-style: dashed;
}

.approvalScroll {
	width: auto;
	height: auto;
	margin: calc(-1 * var(--spacing--4xs));
}

.approvalCards {
	position: relative;
	/* The padding keeps the card shadow visible in the scroll box. */
	padding: var(--spacing--4xs);
	/* Approval details scroll on their own. Keep room for the card header and up to 3 options. */
	--approval-card--body--max-height: calc(60vh - var(--height--lg) * 6);
}

.backgroundJobList {
	list-style: none;
	margin: 0;
	padding: 0;
	width: 100%;
	max-height: 20vh;
	overflow-y: auto;

	li {
		display: flex;
		align-items: baseline;
		gap: var(--spacing--2xs);
		padding-block: var(--spacing--3xs);
		font-size: var(--font-size--sm);
		color: var(--text-color--subtle);
		overflow-wrap: anywhere;
		line-height: var(--line-height--lg);
	}
}

.jobLabel {
	flex: 1;
	min-width: 0;
}

.jobProgress {
	flex-shrink: 0;
	white-space: nowrap;
	font-variant-numeric: tabular-nums;
}

.jobStatus {
	display: inline-flex;
	flex-shrink: 0;
	line-height: inherit;
	color: var(--color--foreground--shade-2);

	&[data-status='completed'] {
		color: var(--color--success);
		@include motion.fade-in;
	}

	&[data-status='failed'] {
		color: var(--color--danger);
	}
}

.jobWaiting circle {
	fill: currentColor;
}

.jobTraceLabel {
	display: inline-flex;
	align-items: center;
	gap: var(--spacing--2xs);
}

.backgroundJobActions {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: var(--spacing--sm);
}

.jobStopButton {
	--button--color: var(--color--text);
	--button--color--background-hover: transparent;
	--button--color--background-active: transparent;

	padding: 0;
	font-size: var(--font-size--2xs);
	font-weight: var(--font-weight--regular);
	line-height: var(--line-height--lg);

	&:hover:not(:disabled) {
		color: var(--color--primary);
	}

	&:active:not(:disabled) {
		color: var(--color--primary--shade-1);
	}
}

.jobSpinner {
	flex-shrink: 0;
	color: var(--color--primary);
}

.jobTimer {
	font-variant-numeric: tabular-nums;
	font-size: var(--font-size--xs);
	color: var(--text-color--subtler);
}

.attachmentsStrip {
	display: flex;
	flex-wrap: wrap;
	gap: var(--spacing--3xs);
	padding: var(--spacing--3xs) var(--spacing--2xs) 0;
}

.errorBanner {
	margin: var(--spacing--sm);
	flex-shrink: 0;
}

.errorBannerBody {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	flex: 1;
	min-width: 0;
}

.errorBannerTitle {
	font-weight: var(--font-weight--medium);
}

.errorBannerDetail {
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
}

.warningBanner {
	margin: var(--spacing--sm);
	flex-shrink: 0;
}

.warningBannerBody {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--5xs);
	flex: 1;
	min-width: 0;
}

.warningBannerTitle {
	font-weight: var(--font-weight--medium);
}

.warningBannerDetail {
	font-size: var(--font-size--2xs);
	color: var(--text-color--subtle);
	word-break: break-word;
}
.attachmentGroup {
	margin-block-start: calc(var(--spacing--4xs) * -1);
}

.testRunNotices {
	display: flex;
	flex-direction: column;
	gap: var(--spacing--xs);
	width: 100%;
	max-width: 32rem;
	margin: 0 auto var(--spacing--sm);
	padding: 0 var(--spacing--sm);
	box-sizing: border-box;
}
</style>
