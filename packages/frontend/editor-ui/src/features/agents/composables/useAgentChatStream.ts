import {
	ref,
	reactive,
	computed,
	readonly,
	watch,
	onScopeDispose,
	shallowRef,
	toRaw,
	type Ref,
} from 'vue';
import { useDocumentVisibility } from '@vueuse/core';
import { usePushConnectionStore } from '@/app/stores/pushConnection.store';
import { TIME } from '@/app/constants/durations';
import { useI18n } from '@n8n/i18n';
import { useRootStore } from '@n8n/stores/useRootStore';
import { isRecord } from '@n8n/utils/is-record';
import type {
	AgentBuilderOpenSuspension,
	AgentChatMessagesResponse,
	AgentChatMode,
	AgentChatQueueItem,
	AgentPersistedMessageDto,
	AgentSseEvent,
	AgentTokenUsage,
	CancellationResumeData,
	GuardrailRouteFailureReason,
} from '@n8n/api-types';
import {
	AGENT_CHAT_ERROR_CODES,
	applyForwardedChildChunk,
	APPROVAL_TOOL_NAME,
	emptyChildTrace,
	toolCallSimulationSchema,
} from '@n8n/api-types';
import { useToast } from '@n8n/composables/useToast';
import { convertFileToBinaryData, resolveFileMimeType } from '@/app/utils/fileUtils';
import {
	agentChatBaseUrl,
	cancelAgentChatExecution,
	cancelAgentChatRun,
	clearTestChatMessages,
	getChatMessages,
	getAgentChatQueue,
	removeAgentQueuedMessage,
	updateAgentQueuedMessage,
	steerAgentQueuedMessage,
	reorderAgentQueuedMessage,
	getTestChatMessages,
	type AgentChatChannel,
} from './useAgentApi';

import {
	applyOpenSuspensions,
	convertDbMessages,
	createStoppedMessage,
	findOpenInteractive,
	findTailOpenInteractive,
	findTailSteerableInteractive,
	getMessageInteractive,
	getMessageInteractives,
	isApprovalSuspendInput,
	rebuildInteractiveFromHistory,
	setMessageInteractives,
	upsertMessageInteractive,
} from '@/features/ai/shared/agentsChat/messageMappers';
import type { AgentsChatInteractionExtension } from '@/features/ai/shared/agentsChat/interactionRegistry';
import { getMessageThinkingSegments } from '@/features/ai/shared/agentsChat/thinking';
import type {
	ChatMessage,
	ChatMessageRenderPart,
	ThinkingSegment,
	ToolCall,
} from '@/features/ai/shared/agentsChat/types';
import { CHAT_MESSAGE_ROLE, CHAT_MESSAGE_STATUS, TOOL_CALL_STATE } from '../constants';
import { summariseToolCall } from '@/features/ai/shared/agentsChat/interactiveSummary';
import {
	isToolInputValidationError,
	settleRejectedToolInputs,
} from '@/features/ai/shared/agentsChat/toolInputValidation';
import { isPolicyRefusedToolOutput } from '@/features/ai/shared/agentsChat/toolPolicyRefusal';
import { approvalDecisionOf } from '@/features/ai/shared/agentsChat/approvalDecision';
import {
	readStreamedToolCatalogTarget,
	resolveToolCatalogCall,
} from '@/features/ai/shared/agentsChat/toolCatalogCall';
import { addReplyAttachments } from '@/features/ai/shared/agentsChat/replyFiles';
import { isBudgetStopCode, type BudgetNoticeCode } from '../utils/budget-config';
import { parseModelGuardrailStop } from '../utils/guardrail-stop';
import { isFailedDelegateOutput } from '../utils/delegate-tool';
import { useAgentExecutionUpdates } from './useAgentExecutionUpdates';
import type { AgentScheduleTest, AgentUsageUpdate } from '../types';

export interface FatalAgentError {
	message: string;
	missing: string[];
}

interface AgentChatWarning {
	message: string;
	server?: string;
	code?: string;
}

const SERVER_BUSY_CODES = [
	AGENT_CHAT_ERROR_CODES.mainBusy,
	AGENT_CHAT_ERROR_CODES.queueFull,
	AGENT_CHAT_ERROR_CODES.lowMemory,
] as const;

export type AgentServerBusyCode = (typeof SERVER_BUSY_CODES)[number];

const isServerBusyCode = (code: string | undefined): code is AgentServerBusyCode =>
	SERVER_BUSY_CODES.some((busyCode) => busyCode === code);

/** n8n had no room for the turn. */
export interface AgentServerBusyNotice {
	code: AgentServerBusyCode;
	/** True when n8n rejected the message before it accepted it, so the draft stays in the composer. */
	draftKept: boolean;
	/** Epoch milliseconds after which a new try can work. */
	retryAt: number;
}

export interface UseAgentChatStreamParams {
	projectId: Ref<string>;
	agentId: Ref<string>;
	/**
	 * When provided, chat mode runs in session-continuation: history is fetched
	 * per-thread and the id is propagated to the backend so further messages
	 * extend the same session.
	 */
	continueSessionId?: Ref<string | undefined>;
	newSession?: Ref<boolean>;
	/**
	 * `'chat'` (default) talks to the builder's draft/test chat; `'n8n-chat'`
	 * talks to the published n8n Chat channel; `'system'` talks to a system
	 * agent, such as the n8n Assistant. See `capabilities` for the differences
	 * between channels.
	 */
	channel?: Ref<AgentChatChannel>;
	/**
	 * Preview chat execution mode when safe testing is enabled (`'test'` runs
	 * simulated; `'live'` runs against real services). Omitted when safe testing
	 * is disabled so the request body stays unchanged.
	 */
	chatMode?: Ref<AgentChatMode | undefined>;
	onHistoryLoaded?: (count: number) => void;
	onSessionCreated?: (sessionId: string) => void;
	onUsageUpdated?: (update: AgentUsageUpdate) => void;
	/** The agent is no longer available in n8n Chat (unpublished before send, or mid-run/resume). */
	onAgentUnavailable?: () => void;
	/**
	 * Builder preview shows the budget stop and alert cards, and the callout of a
	 * guardrail review that did not reach a reviewer. Other chats ignore them.
	 */
	budgetCards?: boolean;
	/** Card types of the chat host. The stream maps suspended tool calls with them. */
	interactionExtensions?: readonly AgentsChatInteractionExtension[];
	/** Called with each event of the chat stream, as received. */
	onStreamEvent?: (event: AgentSseEvent) => void;
	/**
	 * The `references` of a sent message, from the client context that it sends.
	 * The history gives the same references after a reload.
	 */
	messageReferences?: (clientContext: Record<string, unknown> | undefined) => unknown[];
}

type ResumePayload =
	| {
			runId: string;
			toolCallId: string;
			resumeData: unknown;
	  }
	| {
			runId: string;
			toolCallId: string;
			cancelled: true;
			text: string;
	  };

const STOP_ACCEPTANCE_TIMEOUT_MS = 30 * TIME.SECOND;
/** Turns in one page of a thread's history. */
const HISTORY_PAGE_SIZE = 20;
const MAX_WAITING_STREAMS = 2;
const MAX_START_VALIDATION_ATTEMPTS = 3;

function warningKey(warning: AgentChatWarning): string {
	return JSON.stringify([warning.code ?? '', warning.server ?? '', warning.message]);
}

export function useAgentChatStream(params: UseAgentChatStreamParams) {
	const rootStore = useRootStore();
	const extensions = params.interactionExtensions ?? [];
	const locale = useI18n();
	const { showError } = useToast();
	const channel = params.channel ?? ref<AgentChatChannel>('chat');
	/**
	 * What the current channel supports. n8n Chat has no single default thread
	 * to fall back to like the builder's test chat — `previewHistory` gates
	 * that fallback.
	 */
	const capabilities = computed(() => ({
		previewHistory: channel.value === 'chat',
		/** Only the builder chat has a session detail view to link a background job's trace to. */
		traceLinks: channel.value === 'chat',
	}));

	const messages = ref<ChatMessage[]>([]);
	const isStreamOpen = ref(false);
	const isSubmitting = ref(false);
	const queuedMessages = ref<AgentChatQueueItem[]>([]);
	const removingQueueIds = ref(new Set<string>());
	const steeringQueueIds = ref(new Set<string>());
	const isReorderingQueue = ref(false);
	const consumedQueueIds = new Set<string>();
	/**
	 * The first send of a new session shows its message before the run starts, so the
	 * chat does not flash empty. The run takes the message over, or the send removes it.
	 */
	const earlySend = shallowRef<{ message: ChatMessage; queueId?: string }>();
	// A list rebuilt with `map` or `filter` holds proxies, which `indexOf` does not match.
	const indexOfMessage = (message: ChatMessage) =>
		messages.value.findIndex((item) => toRaw(item) === toRaw(message));
	const steerableExecutionId = ref<string | null>(null);
	const streams = new Map<AbortController, StreamSession>();
	/**
	 * Budget notices attached by streams that already ended, bucketed by the
	 * target (project, agent, session) that produced them, then keyed by
	 * execution id (or message id before `done`). The history read that
	 * follows `done` consumes its own target's bucket once; a later refresh
	 * must not reinsert a stop card and block Send again, and a refresh for
	 * another target must not inherit it.
	 */
	const pendingBudgetNotices = new Map<
		string,
		Map<string, { notices: NonNullable<ChatMessage['budgetNotices']>; source: ChatMessage }>
	>();
	/**
	 * Model-guardrail stops from streams that just ended, bucketed by target,
	 * then keyed by execution id (or message id before `done`). History stores
	 * the code on the turn, so a refresh carries only this bucket. It must not
	 * copy a stop from an older turn that the newest page no longer holds.
	 */
	const pendingGuardrailStops = new Map<
		string,
		Map<string, { code: string; source: ChatMessage }>
	>();
	let queueVersion = 0;
	let submissionVersion = 0;
	const activeExecutionId = ref<string | null>(null);
	const acceptedSessionId = ref<string>();
	const isRecovering = ref(false);
	const isStreaming = computed(
		() => isStreamOpen.value || activeExecutionId.value !== null || isRecovering.value,
	);
	const isCancelling = ref(false);
	const canSteer = computed(
		() =>
			!!steerableExecutionId.value &&
			steerableExecutionId.value === activeExecutionId.value &&
			!isCancelling.value &&
			!isLoadingHistory.value &&
			!findTailOpenInteractive(messages.value),
	);
	let stopTargetId: string | undefined;
	const abortController = ref<AbortController | null>(null);
	const streamSettlements = new WeakMap<AbortController, Promise<void>>();
	const historyLoaded = ref(false);
	const isLoadingHistory = ref(false);
	/** Cursor of the next older page of the thread. `null` when no older turns exist. */
	const olderMessagesCursor = ref<string | null>(null);
	/** The task that this session tests. A schedule test runs once and takes no further messages. */
	const sessionTestTaskId = ref<string>();
	/** Whether `messages` starts with turns from older pages, which a refresh must keep. */
	let hasLoadedOlderPages = false;
	/** Stops a second load of the same page while one runs. */
	let isLoadingOlderMessages = false;
	const hasOlderMessages = computed(() => olderMessagesCursor.value !== null);
	const pushStore = usePushConnectionStore();
	const visibility = useDocumentVisibility();
	let disposed = false;
	let historyVersion = 0;
	let streamVersion = 0;
	let ownershipVersion = 0;
	let refreshAfterStream = false;
	let retryCount = 0;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;
	let stopAcceptanceTimer: ReturnType<typeof setTimeout> | undefined;
	let acknowledgedSessionId: string | undefined;
	const targetKey = () =>
		JSON.stringify([params.projectId.value, params.agentId.value, params.continueSessionId?.value]);
	function acknowledgeSessionCreation(sessionId = params.continueSessionId?.value): void {
		if (
			!sessionId ||
			params.newSession?.value !== true ||
			sessionId !== params.continueSessionId?.value ||
			sessionId === acknowledgedSessionId
		) {
			return;
		}
		acknowledgedSessionId = sessionId;
		params.onSessionCreated?.(sessionId);
	}
	/** The server creates a client-minted session with its first message. Before that, any read gets a 404. */
	function isUncreatedNewSession(): boolean {
		const sessionId = params.continueSessionId?.value;
		return params.newSession?.value === true && !!sessionId && sessionId !== acknowledgedSessionId;
	}
	/**
	 * Set when the backend rejects the stream because the agent itself is
	 * misconfigured (missing instructions / model / credential). Cleared when the
	 * next execution starts so users can retry without a manual dismiss.
	 */
	const fatalError = ref<FatalAgentError | null>(null);
	/**
	 * Non-fatal warnings emitted during a run (e.g. an MCP server that failed to
	 * connect, so its tools were skipped). The run continues; these are shown to
	 * the user as a warning callout. Visible warnings clear when the next execution starts;
	 * explicitly dismissed warnings stay hidden for this composable instance.
	 */
	const warnings = ref<AgentChatWarning[]>([]);
	const dismissedWarningKeys = new Set<string>();
	const modelCheckStage = ref<'input' | 'output' | null>(null);
	/**
	 * Set when n8n rejects a turn because it has no room now. Cleared when n8n
	 * accepts the next message, and when the chat changes.
	 */
	const serverBusy = ref<AgentServerBusyNotice | null>(null);
	/** Messages that a host sent: their text is not in the composer. */
	const sentOutsideComposer = new WeakSet<ChatMessage>();

	const messagingState = computed<
		'idle' | 'waitingFirstChunk' | 'receiving' | 'checkingInput' | 'checkingOutput'
	>(() => {
		if (modelCheckStage.value === 'input') return 'checkingInput';
		if (modelCheckStage.value === 'output') return 'checkingOutput';
		if (!isStreaming.value && !earlySend.value) return 'idle';
		const lastMsg = messages.value[messages.value.length - 1];
		if (!lastMsg || lastMsg.role === CHAT_MESSAGE_ROLE.USER) return 'waitingFirstChunk';
		return 'receiving';
	});

	async function refreshHistory({
		clearOnNotFound = false,
		silent = false,
	}: {
		clearOnNotFound?: boolean;
		silent?: boolean;
	} = {}): Promise<boolean> {
		if (disposed) return false;
		const continueId = params.continueSessionId?.value ?? acceptedSessionId.value;
		// Reject outdated session, request, and stream snapshots to preserve the current conversation.
		const target = targetKey();
		const version = ++historyVersion;
		const streamAtStart = streamVersion;
		const isCurrent = () => !disposed && target === targetKey() && version === historyVersion;
		try {
			let dbMessages: AgentPersistedMessageDto[];
			let openSuspensions: AgentBuilderOpenSuspension[] = [];
			let runningExecutionId: string | null | undefined;
			let nextCursor: string | null = null;
			let testTaskId: string | undefined;
			if (continueId) {
				const envelope = await getChatMessages(
					rootStore.restApiContext,
					params.projectId.value,
					params.agentId.value,
					continueId,
					channel.value,
					{ limit: HISTORY_PAGE_SIZE },
				);
				dbMessages = envelope.messages;
				openSuspensions = envelope.openSuspensions;
				runningExecutionId = envelope.activeExecutionId;
				nextCursor = envelope.nextCursor ?? null;
				testTaskId = envelope.testTaskId;
			} else if (!capabilities.value.previewHistory) {
				// A fresh n8n Chat has no default thread to fall back to (unlike the
				// builder's single test chat) — nothing to load until the first
				// message mints a session.
				dbMessages = [];
				runningExecutionId = null;
			} else {
				const envelope = await getTestChatMessages(
					rootStore.restApiContext,
					params.projectId.value,
					params.agentId.value,
				);
				dbMessages = envelope.messages;
				openSuspensions = envelope.openSuspensions;
				runningExecutionId = envelope.activeExecutionId;
			}
			if (!isCurrent()) return false;
			if (continueId) acknowledgeSessionCreation(continueId);
			// A session never stops being a schedule test. The target watcher clears the mark.
			if (testTaskId) sessionTestTaskId.value = testTaskId;
			retryCount = 0;
			clearTimeout(retryTimer);
			if (!isStreamOpen.value && streamAtStart === streamVersion) {
				const history = restoreGuardrailStops(
					restoreBudgetNotices(
						restoreGuardrailNotices(
							applyOpenSuspensions(
								convertDbMessages(dbMessages, extensions),
								openSuspensions,
								extensions,
							),
						),
					),
				);
				// A new session's history holds its first message only after its run starts.
				const early = earlySend.value?.message;
				const hasRun = history.some((message) => message.role === CHAT_MESSAGE_ROLE.USER);
				const newestPage = early && !hasRun ? [...history, early] : history;
				const olderTurns = hasLoadedOlderPages ? turnsBefore(newestPage) : undefined;
				if (olderTurns) {
					// Keep the older pages that the user loaded. Their cursor stays valid.
					messages.value = [...olderTurns, ...newestPage];
				} else {
					messages.value = newestPage;
					olderMessagesCursor.value = nextCursor;
					hasLoadedOlderPages = false;
				}
				if (hasRun) earlySend.value = undefined;
				isRecovering.value = false;
				if (runningExecutionId !== undefined) activeExecutionId.value = runningExecutionId;
				if (isCancelling.value) reconcileStop();
			} else if (isStreamOpen.value) {
				refreshAfterStream = true;
			} else {
				refreshHistoryFromPush();
			}
			return true;
		} catch (error) {
			if (!isCurrent()) return false;
			const status = (error as { httpStatusCode?: number } | null)?.httpStatusCode;
			if (status === 404) {
				if (!isStreamOpen.value && streamAtStart === streamVersion && !activeExecutionId.value) {
					isRecovering.value = false;
					isCancelling.value = false;
				}
				if (
					clearOnNotFound &&
					!activeExecutionId.value &&
					!isStreamOpen.value &&
					streamAtStart === streamVersion
				) {
					messages.value = [];
					resetOlderMessages();
				}
				return clearOnNotFound;
			} else if (!silent) {
				showError(error, locale.baseText('agents.chat.loadHistory.error'));
			}
			// Keep the current transcript and retry twice before waiting for another update or recovery event.
			if (retryCount < 2) {
				clearTimeout(retryTimer);
				retryTimer = setTimeout(() => refreshHistoryFromPush(), TIME.SECOND * 2 ** retryCount++);
			}
			return false;
		}
	}

	/**
	 * The loaded messages of the turns before `newestPage`. `undefined` when the
	 * loaded messages and the page have no turn in common, so that a gap could
	 * exist between them.
	 */
	function turnsBefore(newestPage: ChatMessage[]): ChatMessage[] | undefined {
		const pageExecutionIds = new Set(newestPage.map((message) => message.executionId));
		const firstShared = messages.value.findIndex(
			(message) => message.executionId !== undefined && pageExecutionIds.has(message.executionId),
		);
		return firstShared === -1 ? undefined : messages.value.slice(0, firstShared);
	}

	/**
	 * The chat messages of a response that holds older turns. Open suspensions
	 * belong to the newest turn, so these turns settle their tool calls.
	 */
	function toOlderMessages(envelope: AgentChatMessagesResponse): ChatMessage[] {
		return applyOpenSuspensions(convertDbMessages(envelope.messages, extensions), [], extensions);
	}

	function resetOlderMessages(): void {
		olderMessagesCursor.value = null;
		hasLoadedOlderPages = false;
		isLoadingOlderMessages = false;
	}

	/**
	 * Load the next older page of the thread and add it before the loaded
	 * messages. Rejects when the request fails, so the caller can offer a retry.
	 */
	async function loadOlderMessages(): Promise<void> {
		const cursor = olderMessagesCursor.value;
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (cursor === null || !threadId || disposed || isLoadingOlderMessages) return;
		const target = targetKey();
		// A refresh that drops the older pages, or a new target, makes this page stale.
		const isCurrent = () =>
			!disposed && target === targetKey() && olderMessagesCursor.value === cursor;
		isLoadingOlderMessages = true;
		try {
			const envelope = await getChatMessages(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				threadId,
				channel.value,
				{ limit: HISTORY_PAGE_SIZE, cursor },
			);
			if (!isCurrent()) return;
			const loadedIds = new Set(messages.value.map((message) => message.id));
			const older = toOlderMessages(envelope).filter((message) => !loadedIds.has(message.id));
			// Hosts with sync watchers, such as the Assistant preview, skip turns that load as
			// history. Mark the older turns as history only while they are added.
			const wasLoadingHistory = isLoadingHistory.value;
			isLoadingHistory.value = true;
			messages.value = [...older, ...messages.value];
			// The older page was settled alone. A retry on a newer page can make its rejected calls quiet.
			settleRejectedToolInputs(messages.value);
			isLoadingHistory.value = wasLoadingHistory;
			olderMessagesCursor.value = envelope.nextCursor ?? null;
			hasLoadedOlderPages = true;
		} finally {
			if (target === targetKey()) isLoadingOlderMessages = false;
		}
	}

	/**
	 * Every message of the thread, also the older turns that are not loaded.
	 * Fetches the whole thread only when older turns exist. Leaves `messages`
	 * as it is.
	 */
	async function getFullHistory(): Promise<ChatMessage[]> {
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (olderMessagesCursor.value === null || !threadId) return messages.value;
		const envelope = await getChatMessages(
			rootStore.restApiContext,
			params.projectId.value,
			params.agentId.value,
			threadId,
			channel.value,
		);
		const thread = toOlderMessages(envelope);
		// The loaded messages can be newer than the response, for example a live reply.
		const loadedExecutionIds = new Set(messages.value.map((message) => message.executionId));
		const firstLoaded = thread.findIndex(
			(message) => message.executionId !== undefined && loadedExecutionIds.has(message.executionId),
		);
		return firstLoaded === -1 ? thread : [...thread.slice(0, firstLoaded), ...messages.value];
	}

	async function loadHistory(): Promise<void> {
		if (historyLoaded.value) return;
		if (isUncreatedNewSession()) {
			historyLoaded.value = true;
			params.onHistoryLoaded?.(0);
			return;
		}
		isLoadingHistory.value = true;
		isRecovering.value = true;
		const queue = refreshQueue();
		const loaded = await refreshHistory({ clearOnNotFound: true });
		await queue;
		historyLoaded.value = true;
		isLoadingHistory.value = false;
		// A running resume can have no messages yet. Keep its session selected.
		if (loaded && (messages.value.length > 0 || !isStreaming.value)) {
			params.onHistoryLoaded?.(messages.value.length);
		}
	}

	// A turn can complete with no stream attached — a Wait node finishing wakes the
	// run server-side, long after this chat's SSE stream closed.
	const refreshHistoryFromPush = useAgentExecutionUpdates(
		{
			projectId: params.projectId,
			agentId: params.agentId,
			// A continued session is pinned to one thread; the default test chat has
			// only one, so any update for this agent is the chat being shown.
			...(params.continueSessionId ? { threadId: params.continueSessionId } : {}),
		},
		async () => {
			await refreshQueue();
			// Defer history refreshes until the local stream ends to preserve streamed text.
			if (isStreamOpen.value) {
				refreshAfterStream = true;
				return;
			}
			await refreshHistory({ silent: true });
		},
		() => {
			historyVersion++;
			retryCount = 0;
			clearTimeout(retryTimer);
		},
	);

	async function refreshQueue(): Promise<void> {
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (!threadId || disposed) return;
		const target = targetKey();
		const version = ++queueVersion;
		try {
			const result = await getAgentChatQueue(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				threadId,
				channel.value,
			);
			if (!disposed && target === targetKey() && version === queueVersion) {
				queuedMessages.value = result.items.filter(
					(item) => !consumedQueueIds.has(item.id) && item.id !== earlySend.value?.queueId,
				);
				steerableExecutionId.value = result.steerableExecutionId ?? null;
			}
		} catch {
			// Background refresh: keep the last known queue. The next push event or reconnect
			// retries, and a toast on every failed poll floods the UI while n8n is unreachable.
		}
	}

	async function updateQueuedMessage(
		queueId: string,
		message: string,
	): Promise<'updated' | 'unavailable' | 'failed'> {
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (!threadId || disposed) return 'failed';
		const target = targetKey();
		try {
			await updateAgentQueuedMessage(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				threadId,
				queueId,
				{ message },
				channel.value,
			);
			if (disposed || target !== targetKey()) return 'failed';
			queueVersion++;
			queuedMessages.value = queuedMessages.value.map((item) =>
				item.id === queueId ? { ...item, message: message.trim() } : item,
			);
			return 'updated';
		} catch (error) {
			if (disposed || target !== targetKey()) return 'failed';
			const status = isRecord(error) ? error.httpStatusCode : undefined;
			if (status === 404 || status === 409) return 'unavailable';
			showError(error, locale.baseText('agents.chat.queue.editError'));
			return 'failed';
		} finally {
			if (!disposed && target === targetKey()) refreshHistoryFromPush();
		}
	}

	async function reorderQueuedMessage(
		queueId: string,
		targetQueueId: string,
		expectedQueueIds: string[],
	): Promise<void> {
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (!threadId || disposed || isReorderingQueue.value) return;
		const target = targetKey();
		isReorderingQueue.value = true;
		try {
			await reorderAgentQueuedMessage(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				threadId,
				queueId,
				{ targetQueueId, expectedQueueIds },
				channel.value,
			);
		} catch (error) {
			if (!disposed && target === targetKey()) {
				const status = isRecord(error) ? error.httpStatusCode : undefined;
				const key =
					status === 404 || status === 409
						? 'agents.chat.queue.reorderUnavailable'
						: 'agents.chat.queue.reorderError';
				showError(error, locale.baseText(key));
			}
		} finally {
			if (!disposed && target === targetKey()) {
				await refreshQueue();
				if (!disposed && target === targetKey()) isReorderingQueue.value = false;
			}
		}
	}

	async function steerQueuedMessage(queueId: string): Promise<void> {
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		const executionId = steerableExecutionId.value;
		if (!threadId || !executionId || !canSteer.value || steeringQueueIds.value.has(queueId)) return;
		const target = targetKey();
		steeringQueueIds.value.add(queueId);
		try {
			await steerAgentQueuedMessage(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				threadId,
				queueId,
				{ executionId },
				channel.value,
			);
			if (disposed || target !== targetKey()) return;
			queuedMessages.value = queuedMessages.value.map((item) =>
				item.id === queueId ? { ...item, steeringExecutionId: executionId } : item,
			);
		} catch (error) {
			if (!disposed && target === targetKey())
				showError(error, locale.baseText('agents.chat.queue.steerError'));
		} finally {
			if (!disposed && target === targetKey()) {
				queueVersion++;
				await refreshQueue();
				steeringQueueIds.value.delete(queueId);
			}
		}
	}

	async function removeQueuedMessage(queueId: string): Promise<'removed' | 'failed'> {
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (!threadId || removingQueueIds.value.has(queueId)) return 'failed';
		const target = targetKey();
		removingQueueIds.value.add(queueId);
		try {
			await removeAgentQueuedMessage(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				threadId,
				queueId,
				channel.value,
			);
			if (disposed || target !== targetKey()) return 'failed';
			queueVersion++;
			queuedMessages.value = queuedMessages.value.filter((item) => item.id !== queueId);
			for (const [controller, session] of streams) {
				if (session.queueId === queueId && !session.executionId) controller.abort();
			}
			return 'removed';
		} catch (error) {
			if (!disposed && target === targetKey())
				showError(error, locale.baseText('agents.chat.queue.removeError'));
			return 'failed';
		} finally {
			if (target === targetKey()) {
				removingQueueIds.value.delete(queueId);
				refreshHistoryFromPush();
			}
		}
	}

	const removeQueueListener = pushStore.addEventListener((event) => {
		if (
			event.type === 'agentMessageQueueUpdated' &&
			event.data.projectId === params.projectId.value &&
			event.data.agentId === params.agentId.value &&
			event.data.threadId === (params.continueSessionId?.value ?? acceptedSessionId.value)
		) {
			queueVersion++;
			refreshHistoryFromPush();
		}
	});

	// Recover missed updates when the preview reopens, reconnects, becomes visible, or changes session.
	function refresh() {
		retryCount = 0;
		clearTimeout(retryTimer);
		// Push updates still refresh: they prove that the session exists.
		if (isUncreatedNewSession()) {
			isRecovering.value = false;
			return;
		}
		refreshHistoryFromPush();
	}
	watch(
		[activeExecutionId, abortController],
		() => {
			ownershipVersion++;
		},
		{ flush: 'sync' },
	);
	watch(
		() => pushStore.isConnected,
		(connected) => {
			if (connected) refresh();
		},
	);
	watch(visibility, (value) => {
		if (value === 'visible') refresh();
	});
	watch(targetKey, () => {
		detachStream();
		messages.value = [];
		resetOlderMessages();
		earlySend.value = undefined;
		queuedMessages.value = [];
		removingQueueIds.value.clear();
		steeringQueueIds.value.clear();
		isReorderingQueue.value = false;
		consumedQueueIds.clear();
		// A busy rejection belongs to the chat that got it.
		serverBusy.value = null;
		steerableExecutionId.value = null;
		queueVersion++;
		activeExecutionId.value = null;
		acceptedSessionId.value = undefined;
		sessionTestTaskId.value = undefined;
		isRecovering.value = true;
		isCancelling.value = false;
		stopTargetId = undefined;
		historyVersion++;
		streamVersion++;
		refresh();
	});
	// Clear retry timers and ignore late responses when this chat closes.
	onScopeDispose(() => {
		disposed = true;
		removeQueueListener();
		detachStream();
		clearTimeout(retryTimer);
	});

	/** Returns false when the request failed, so the chat did not change. */
	async function clearHistory(): Promise<boolean> {
		try {
			await clearTestChatMessages(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
			);
			messages.value = [];
			resetOlderMessages();
			return true;
		} catch (error) {
			showError(error, locale.baseText('agents.chat.clearHistory.error'));
			return false;
		}
	}

	// -------------------------------------------------------------------------
	// SSE handler — typed AgentSseEvent dispatch
	// -------------------------------------------------------------------------

	interface StreamSession {
		stopReport?: boolean;
		target: string;
		controller: AbortController;
		queueId?: string;
		userMessage?: ChatMessage;
		executionId?: string;
		sessionId?: string;
		usageComplete?: boolean;
		needsStartValidation?: boolean;
		silentBeforeStart?: boolean;
		busy?: boolean;
		/** Gets the queue item id when the message was queued rather than started. */
		onAccepted?: (queueId?: string) => void;
		/**
		 * Set when the stream emitted an `error` event. Callers (notably
		 * `resume`) inspect this so they can roll back optimistic UI state
		 * that was applied before the round-trip.
		 */
		errorEmitted: boolean;
		/** Set when the stream reaches a valid terminal event. */
		terminalEventReceived: boolean;
		/**
		 * Cursor pointing at the ChatMessage currently being filled by
		 * text/reasoning/tool-input events. `start-step` / `finish-step`
		 * boundaries clear it; the next text/tool event lazily mints a fresh
		 * ChatMessage.
		 */
		current?: ChatMessage;
		/** Tracks any messages we minted so we can flip `streaming → success` on done. */
		minted: Set<ChatMessage>;
		reasoningStartedAt: Map<string, number>;
		openReasoning: Map<string, ThinkingSegment>;
		/** The streamed input of each call_tool call, until it names the tool that the call runs. */
		toolCatalogInputPrefixes: Map<string, string>;
		/** Epoch ms when the execution started. The minted messages carry it as the turn start. */
		startedAt?: number;
	}

	/**
	 * Lazily mint a ChatMessage when the next text/reasoning/tool event needs
	 * one. The id is FE-issued (used as a v-for key) — the wire format no
	 * longer carries a server-minted messageId.
	 */
	function ensureCurrent(session: StreamSession): ChatMessage {
		if (session.current) return session.current;

		const msg = reactive<ChatMessage>({
			id: crypto.randomUUID(),
			role: 'assistant',
			content: '',
			toolCalls: [],
			status: CHAT_MESSAGE_STATUS.STREAMING,
			executionId: session.executionId,
			turnStartedAt: (session.startedAt ??= Date.now()),
			...(session.stopReport ? { stopReport: true } : {}),
		});
		messages.value.push(msg);
		session.current = msg;
		session.minted.add(msg);
		return msg;
	}

	/** Owner-aware notice identity: same code and same budget owner. */
	function sameBudgetNotice(
		a: { code: string; agentId?: string },
		b: { code: string; agentId?: string },
	): boolean {
		return a.code === b.code && a.agentId === b.agentId;
	}

	function attachBudgetNotice(
		session: StreamSession,
		code: 'budget.monthly' | 'budget.session' | 'budget.alert' | 'budget.credits',
		agentId?: string,
	): void {
		const msg = ensureCurrent(session);
		const notices = msg.budgetNotices ?? [];
		// Distinct budget owners keep separate cards for the same code.
		const matchesNotice = (notice: { code: string; agentId?: string }) =>
			sameBudgetNotice(notice, { code, agentId });
		if (notices.some(matchesNotice)) return;
		msg.budgetNotices = [
			...notices,
			{ id: crypto.randomUUID(), code, ...(agentId !== undefined ? { agentId } : {}) },
		];
		const key = session.executionId ?? msg.id;
		let forTarget = pendingBudgetNotices.get(session.target);
		if (!forTarget) {
			forTarget = new Map();
			pendingBudgetNotices.set(session.target, forTarget);
		}
		const entry = forTarget.get(key) ?? { notices: [], source: msg };
		if (!entry.notices.some(matchesNotice)) {
			entry.notices.push({
				id: crypto.randomUUID(),
				code,
				...(agentId !== undefined ? { agentId } : {}),
			});
		}
		forTarget.set(key, entry);
	}

	/**
	 * The last assistant message of the running turn: the cursor, or else the
	 * last assistant message after the most recent user message. Undefined when
	 * the turn has no assistant message yet.
	 */
	function findLastAssistantOfTurn(session: StreamSession): ChatMessage | undefined {
		if (session.current) return session.current;
		for (let index = messages.value.length - 1; index >= 0; index--) {
			const message = messages.value[index];
			if (message.role === CHAT_MESSAGE_ROLE.USER) return undefined;
			if (message.role === CHAT_MESSAGE_ROLE.ASSISTANT) return message;
		}
		return undefined;
	}

	function attachGuardrailNotice(
		session: StreamSession,
		code: string,
		reason: GuardrailRouteFailureReason,
	): void {
		// The notice arrives while a tool runs, after `finish-step` cleared the cursor.
		// Minting a bubble here would split the tool run and the final answer.
		const msg = findLastAssistantOfTurn(session) ?? ensureCurrent(session);
		const notices = msg.guardrailNotices ?? [];
		if (notices.some((notice) => notice.code === code && notice.reason === reason)) return;
		msg.guardrailNotices = [...notices, { id: crypto.randomUUID(), code, reason }];
	}

	/**
	 * Review-failed callouts are live-stream only, like budget cards, and a
	 * history read replaces the transcript. Carry them from the messages being
	 * replaced onto the persisted message of the same execution. A callout whose
	 * turn has no persisted assistant message yet is dropped.
	 */
	function restoreGuardrailNotices(next: ChatMessage[]): ChatMessage[] {
		const byExecution = new Map<string, NonNullable<ChatMessage['guardrailNotices']>>();
		for (const message of messages.value) {
			if (!message.guardrailNotices?.length || message.executionId === undefined) continue;
			const merged = byExecution.get(message.executionId) ?? [];
			for (const notice of message.guardrailNotices) {
				if (!merged.some((item) => item.code === notice.code && item.reason === notice.reason)) {
					merged.push(notice);
				}
			}
			byExecution.set(message.executionId, merged);
		}
		if (byExecution.size === 0) return next;

		const restored = next.map((message) => ({ ...message }));
		for (let index = restored.length - 1; index >= 0; index--) {
			const message = restored[index];
			if (message.role !== CHAT_MESSAGE_ROLE.ASSISTANT || message.executionId === undefined)
				continue;
			const notices = byExecution.get(message.executionId);
			if (!notices) continue;
			message.guardrailNotices = notices;
			byExecution.delete(message.executionId);
		}
		return restored;
	}

	/**
	 * Budget cards are live-stream only: the stream attaches them to the
	 * minted bubble, and every history read replaces the transcript wholesale.
	 * Carry them forward from the messages being replaced — plus the bucket of
	 * the streams that just ended — so a trailing refresh cannot wipe a card
	 * nobody dismissed. Only an explicit clear (cap raised) drops them. A stop
	 * before any assistant text has no persisted message to land on.
	 */
	function restoreBudgetNotices(next: ChatMessage[]): ChatMessage[] {
		const pending = new Map<string, NonNullable<ChatMessage['budgetNotices']>>();
		const sources = new Map<string, ChatMessage>();
		const collect = (
			key: string,
			notices: NonNullable<ChatMessage['budgetNotices']>,
			source: ChatMessage,
		) => {
			const merged = pending.get(key) ?? [];
			for (const notice of notices) {
				if (!merged.some((item) => sameBudgetNotice(item, notice))) merged.push(notice);
			}
			pending.set(key, merged);
			if (!sources.has(key)) sources.set(key, source);
		};
		for (const message of messages.value) {
			if (message.budgetNotices?.length) {
				collect(message.executionId ?? message.id, message.budgetNotices, message);
			}
		}
		// Consume only this target's bucket: buckets of other agents or
		// sessions stay untouched so their own refresh restores them.
		const forTarget = pendingBudgetNotices.get(targetKey());
		if (forTarget) {
			pendingBudgetNotices.delete(targetKey());
			for (const [key, entry] of forTarget) collect(key, entry.notices, entry.source);
		}
		if (pending.size === 0) return next;

		const restored = next.map((message) => ({ ...message }));
		for (let index = restored.length - 1; index >= 0; index--) {
			const message = restored[index];
			if (message.role !== CHAT_MESSAGE_ROLE.ASSISTANT || message.executionId === undefined)
				continue;
			const notices = pending.get(message.executionId);
			if (!notices) continue;
			message.budgetNotices = notices;
			pending.delete(message.executionId);
		}

		for (const [key, notices] of pending) {
			const source = sources.get(key);
			if (!source) continue;
			const anchor =
				source.executionId === undefined
					? -1
					: restored.findLastIndex((message) => message.executionId === source.executionId);
			restored.splice(anchor === -1 ? restored.length : anchor + 1, 0, {
				...source,
				budgetNotices: notices,
			});
		}
		return restored;
	}

	/**
	 * Record a model-guardrail stop from the live stream. The next history
	 * read for this target consumes it.
	 */
	function rememberGuardrailStop(session: StreamSession, message: ChatMessage, code: string): void {
		const key = session.executionId ?? message.id;
		let forTarget = pendingGuardrailStops.get(session.target);
		if (!forTarget) {
			forTarget = new Map();
			pendingGuardrailStops.set(session.target, forTarget);
		}
		forTarget.set(key, { code, source: message });
	}

	/**
	 * A model-guardrail stop is attached to the live bubble, then history
	 * replaces the transcript. Carry that live code onto the replacement turn,
	 * or keep the live bubble when the turn persisted no assistant text yet.
	 * A code already on the replacement (from history) wins. Stops that history
	 * already returned stay on their own turns. This read does not copy them.
	 */
	function restoreGuardrailStops(next: ChatMessage[]): ChatMessage[] {
		const forTarget = pendingGuardrailStops.get(targetKey());
		if (!forTarget || forTarget.size === 0) return next;
		// Consume this target's bucket once. A later refresh must not insert
		// the stop after newer turns push it off the newest page.
		pendingGuardrailStops.delete(targetKey());

		const pending = new Map(forTarget);
		const restored = next.map((message) => ({ ...message }));
		for (let index = restored.length - 1; index >= 0; index--) {
			const message = restored[index];
			if (message.role !== CHAT_MESSAGE_ROLE.ASSISTANT || message.executionId === undefined) {
				continue;
			}
			const entry = pending.get(message.executionId);
			if (!entry) continue;
			if (!message.guardrailStopCode) message.guardrailStopCode = entry.code;
			pending.delete(message.executionId);
		}

		for (const entry of pending.values()) {
			const source = entry.source;
			const anchor =
				source.executionId === undefined
					? -1
					: restored.findLastIndex((message) => message.executionId === source.executionId);
			restored.splice(anchor === -1 ? restored.length : anchor + 1, 0, {
				...source,
				guardrailStopCode: entry.code,
			});
		}
		return restored;
	}

	/**
	 * Drops the given notice codes from the live messages AND from the current
	 * target's pending bucket. Both copies must go: the bucket is consumed by
	 * the next history refresh and would otherwise re-attach a notice already
	 * cleared from the messages. Other codes stay buffered so that refresh
	 * still restores them; buckets of other targets are untouched.
	 */
	function clearBudgetNotices(codes: ReadonlySet<BudgetNoticeCode>): void {
		messages.value = messages.value.map((message) => {
			if (!message.budgetNotices?.some((notice) => codes.has(notice.code))) return message;
			return {
				...message,
				budgetNotices: message.budgetNotices.filter((notice) => !codes.has(notice.code)),
			};
		});
		const forTarget = pendingBudgetNotices.get(targetKey());
		if (!forTarget) return;
		for (const [key, entry] of forTarget) {
			const kept = entry.notices.filter((notice) => !codes.has(notice.code));
			if (kept.length === entry.notices.length) continue;
			if (kept.length === 0) {
				forTarget.delete(key);
			} else {
				forTarget.set(key, { ...entry, notices: kept });
			}
		}
		if (forTarget.size === 0) pendingBudgetNotices.delete(targetKey());
	}

	/** Keeps the parts of a message in the order the agent made them. Adjacent text joins one part. */
	function appendRenderPart(msg: ChatMessage, part: ChatMessageRenderPart): void {
		const parts = (msg.renderParts ??= []);
		const last = parts.at(-1);
		if (part.type === 'text' && last?.type === 'text') {
			last.text += part.text;
			return;
		}
		parts.push(part);
	}

	/** Marks the end of the turn on the messages of the stream. */
	function stopTurn(session: StreamSession, stoppedAt = Date.now()): void {
		for (const msg of session.minted) msg.turnStoppedAt ??= stoppedAt;
	}

	function ensureReasoningSegment(session: StreamSession, id: string): ThinkingSegment {
		const existing = session.openReasoning.get(id);
		if (existing) return existing;

		const msg = ensureCurrent(session);
		const segment = reactive<ThinkingSegment>({
			id,
			content: '',
			startTime: session.reasoningStartedAt.get(id) ?? Date.now(),
		});
		msg.thinkingSegments = [...(msg.thinkingSegments ?? []), segment];
		appendRenderPart(msg, { type: 'reasoning', segmentId: id });
		session.openReasoning.set(id, segment);
		return segment;
	}

	function settleReasoning(session: StreamSession, id: string, endTime = Date.now()): void {
		const segment = session.openReasoning.get(id);
		if (segment) segment.endTime = endTime;
		session.openReasoning.delete(id);
		session.reasoningStartedAt.delete(id);
	}

	function settleOpenReasoning(session: StreamSession): void {
		const endTime = Date.now();
		for (const id of session.openReasoning.keys()) settleReasoning(session, id, endTime);
		session.reasoningStartedAt.clear();
	}

	/**
	 * Find a ToolCall by its `toolCallId`, walking from the latest ChatMessage
	 * backwards. Tool results / execution-start events arrive in fresh LLM
	 * iterations after the tool-call message has been closed by `finish-step`,
	 * so we cannot rely on the cursor — only the natural id.
	 */
	function nameStreamedToolCatalogCall(
		session: StreamSession,
		toolCallId: string,
		delta: string,
	): void {
		const found = findToolCallById(toolCallId);
		if (!found) return;
		const prefixes = session.toolCatalogInputPrefixes;
		const prefix = (prefixes.get(toolCallId) ?? '') + delta;
		const target = readStreamedToolCatalogTarget(found.tc.tool, prefix);
		if (target === undefined) {
			prefixes.set(toolCallId, prefix);
			return;
		}
		prefixes.delete(toolCallId);
		if (target) found.tc.tool = target;
	}

	function findToolCallById(toolCallId: string): { msg: ChatMessage; tc: ToolCall } | null {
		for (let i = messages.value.length - 1; i >= 0; i--) {
			const m = messages.value[i];
			const found = m.toolCalls?.find((t) => t.toolCallId === toolCallId);
			if (found) return { msg: m, tc: found };
		}
		return null;
	}

	function findOpenSuspension(): { runId: string; toolCallId: string } | undefined {
		// Prefer the current turn's card over one abandoned by an earlier turn.
		const interactive =
			findTailOpenInteractive(messages.value) ?? findOpenInteractive(messages.value);
		if (interactive?.runId) {
			return { runId: interactive.runId, toolCallId: interactive.toolCallId };
		}

		for (const message of messages.value) {
			const toolCall = message.toolCalls?.find(
				(tc) => tc.state === TOOL_CALL_STATE.SUSPENDED && tc.runId,
			);
			if (toolCall?.runId) return { runId: toolCall.runId, toolCallId: toolCall.toolCallId };
		}
		return undefined;
	}

	function markMessageSuccessIfSettled(msg: ChatMessage): void {
		if (
			msg.status !== CHAT_MESSAGE_STATUS.AWAITING_USER &&
			msg.status !== CHAT_MESSAGE_STATUS.STREAMING
		)
			return;
		const hasOpenInteractive = getMessageInteractives(msg).some(
			(payload) => payload.resolvedAt === undefined,
		);
		if (!hasOpenInteractive && !msg.toolCalls?.some(isToolCallInFlight))
			msg.status = CHAT_MESSAGE_STATUS.SUCCESS;
	}

	function isToolCallInFlight(toolCall: ToolCall): boolean {
		return (
			toolCall.state === TOOL_CALL_STATE.PENDING ||
			toolCall.state === TOOL_CALL_STATE.RUNNING ||
			toolCall.state === TOOL_CALL_STATE.SUSPENDED
		);
	}

	function markRunCancelled(runId: string): void {
		for (const message of messages.value) {
			const belongsToRun = message.toolCalls?.some((toolCall) => toolCall.runId === runId);
			if (!belongsToRun) continue;

			let changed = false;
			for (const toolCall of message.toolCalls ?? []) {
				if (toolCall.runId !== runId && !isToolCallInFlight(toolCall)) continue;
				markToolCallCancelled(message, toolCall);
				changed = true;
			}
			if (changed) markMessageSuccessIfSettled(message);
		}
	}

	function markToolCallCancelled(message: ChatMessage, toolCall: ToolCall): void {
		toolCall.state = TOOL_CALL_STATE.CANCELLED;
		toolCall.canceled = true;
		const interactive = getMessageInteractive(message, toolCall.toolCallId);
		if (interactive) {
			upsertMessageInteractive(message, {
				...interactive,
				resolvedAt: Date.now(),
				cancelled: true,
			});
		}
	}

	/**
	 * Replace the payload of the keyed host event that a message of this turn
	 * already has. Returns false when the turn has no such event.
	 */
	function replaceKeyedHostEvent(
		session: StreamSession,
		event: Extract<AgentSseEvent, { type: 'host-event' }>,
	): boolean {
		for (const msg of session.minted) {
			const index =
				msg.hostEvents?.findIndex(
					(existing) => existing.name === event.name && existing.key === event.key,
				) ?? -1;
			if (index === -1 || !msg.hostEvents) continue;
			msg.hostEvents = msg.hostEvents.map((existing, i) =>
				i === index ? { ...existing, payload: event.payload } : existing,
			);
			return true;
		}
		return false;
	}

	function holdsOnlyHostEvents(msg: ChatMessage): boolean {
		return (
			!!msg.hostEvents?.length &&
			!msg.content &&
			(msg.toolCalls?.length ?? 0) === 0 &&
			getMessageThinkingSegments(msg).length === 0 &&
			!msg.budgetNotices?.length &&
			!msg.guardrailNotices?.length
		);
	}

	function dropOrphanMintedBubbles(session: StreamSession): void {
		for (const msg of session.minted) {
			if (
				!msg.stopReport &&
				!msg.content &&
				(msg.toolCalls?.length ?? 0) === 0 &&
				getMessageThinkingSegments(msg).length === 0 &&
				!msg.hostEvents?.length
			) {
				messages.value = messages.value.filter((m) => m !== msg);
				session.minted.delete(msg);
			}
		}
	}

	function markInFlightStateFailed(session: StreamSession): void {
		for (const msg of session.minted) {
			if (
				msg.status === CHAT_MESSAGE_STATUS.STREAMING ||
				msg.status === CHAT_MESSAGE_STATUS.AWAITING_USER
			) {
				msg.status = CHAT_MESSAGE_STATUS.ERROR;
			}
			for (const toolCall of msg.toolCalls ?? []) {
				if (isToolCallInFlight(toolCall)) {
					toolCall.state = TOOL_CALL_STATE.ERROR;
				}
			}
			setMessageInteractives(
				msg,
				getMessageInteractives(msg).filter((interactive) => interactive.resolvedAt !== undefined),
			);
		}
		settleRejectedToolInputs(messages.value);
	}

	/**
	 * Settle tool calls left `pending`/`running` after the stream ended (their
	 * terminal events never arrived). Used by `stopGenerating` to recover the
	 * desync where the chat is idle and responsive but tool steps keep pulsing.
	 * Suspended tools are left untouched — they have a `runId` and are still
	 * resolvable through the normal resume/cancel flow.
	 */
	function settleStaleInFlightToolCalls(): void {
		for (const message of messages.value) {
			let changed = false;
			for (const toolCall of message.toolCalls ?? []) {
				if (
					toolCall.state === TOOL_CALL_STATE.PENDING ||
					toolCall.state === TOOL_CALL_STATE.RUNNING
				) {
					toolCall.state = TOOL_CALL_STATE.CANCELLED;
					toolCall.canceled = true;
					changed = true;
				}
			}
			if (changed) markMessageSuccessIfSettled(message);
		}
	}

	function applySteeredMessage(
		event: Extract<AgentSseEvent, { type: 'message-steered' }>,
		session: StreamSession,
	): void {
		if (event.executionId !== session.executionId || consumedQueueIds.has(event.queueId)) return;
		consumedQueueIds.add(event.queueId);
		queueVersion++;
		queuedMessages.value = queuedMessages.value.filter((item) => item.id !== event.queueId);
		for (const [controller, waiting] of streams) {
			if (waiting.queueId === event.queueId && !waiting.executionId) controller.abort();
		}
		if (!messages.value.some((message) => message.id === event.message.id)) {
			settleOpenReasoning(session);
			const steeredAt = Date.now();
			stopTurn(session, steeredAt);
			session.startedAt = steeredAt;
			if (session.current) markMessageSuccessIfSettled(session.current);
			session.current = undefined;
			messages.value.push(
				...convertDbMessages([event.message], extensions).map((message) =>
					message.role === 'user' ? { ...message, continuesRun: true } : message,
				),
			);
		}
	}

	function handleEvent(
		event: AgentSseEvent,
		session: StreamSession,
	): { done?: boolean } | undefined {
		if (session.controller.signal.aborted) return { done: true };
		if (session.executionId && abortController.value !== session.controller) {
			finalizeStream(session);
			return { done: true };
		}
		// Controller validation failures only emit `error`. Any other event proves
		// that the backend admitted and persisted this turn.
		if (event.type !== 'error') acknowledgeSessionCreation();

		switch (event.type) {
			case 'message-queued':
				session.queueId = event.queueId;
				if (session.userMessage && earlySend.value?.message === session.userMessage)
					earlySend.value.queueId = event.queueId;
				acceptedSessionId.value = event.sessionId;
				// n8n accepted a message, also when it opens no live stream for it.
				serverBusy.value = null;
				detachExcessWaitingStreams();
				session.onAccepted?.(event.queueId);
				session.onAccepted = undefined;
				if (consumedQueueIds.has(event.queueId)) {
					session.controller.abort();
					return { done: true };
				}
				queueVersion++;
				refreshHistoryFromPush();
				break;
			case 'message-steered':
				applySteeredMessage(event, session);
				break;
			case 'execution-started':
				if (session.userMessage) {
					const inputMessageId = event.inputMessageIds?.[0];
					if (inputMessageId) session.userMessage.id = inputMessageId;
				}
				for (const [controller, other] of streams) {
					if (controller === session.controller) continue;
					if (other.executionId) {
						finalizeStream(other);
						controller.abort();
					} else {
						// A waiting stream can carry a buffered start from a completed execution.
						other.needsStartValidation = true;
					}
				}
				abortController.value = session.controller;
				isStreamOpen.value = true;
				session.startedAt ??= Date.now();
				streamVersion++;
				fatalError.value = null;
				warnings.value = [];
				modelCheckStage.value = null;
				serverBusy.value = null;
				if (session.userMessage) {
					const started = messages.value.some(
						(message) =>
							message.role === CHAT_MESSAGE_ROLE.USER && message.executionId === event.executionId,
					);
					const startedMessage = {
						...session.userMessage,
						content: event.message ?? session.userMessage.content,
						executionId: event.executionId,
					};
					// The run takes the place of the message that its send showed early.
					const isEarly = earlySend.value?.message === session.userMessage;
					if (isEarly) earlySend.value = undefined;
					const earlyIndex = isEarly ? indexOfMessage(session.userMessage) : -1;
					if (earlyIndex >= 0) {
						messages.value.splice(earlyIndex, 1, ...(started ? [] : [startedMessage]));
					} else if (!started) {
						messages.value.push(startedMessage);
					}
				}
				queueVersion++;
				queuedMessages.value = queuedMessages.value.filter((item) => item.id !== session.queueId);
				void refreshQueue();
				clearTimeout(stopAcceptanceTimer);
				session.executionId = event.executionId;
				session.sessionId = event.sessionId;
				notifyUsage(session);
				session.stopReport = event.stopReport;
				activeExecutionId.value = event.executionId;
				acceptedSessionId.value = event.sessionId;
				session.onAccepted?.();
				session.onAccepted = undefined;
				if (isCancelling.value) reconcileStop();
				break;
			case 'start-step':
			case 'finish-step':
				// LLM iteration boundary — the next text/tool event mints a
				// fresh ChatMessage. We don't flip status here; `done` is what
				// finalizes the message at the end of the stream. A message with
				// only host events, such as the turn setup sends before the first
				// step, takes the next step too, as the history shows it.
				if (!session.stopReport && !(session.current && holdsOnlyHostEvents(session.current))) {
					session.current = undefined;
				}
				break;
			case 'model-input-check-start':
				modelCheckStage.value = 'input';
				break;
			case 'model-input-check-end':
				if (modelCheckStage.value === 'input') modelCheckStage.value = null;
				break;
			case 'model-output-check-start':
				modelCheckStage.value = 'output';
				break;
			case 'model-output-check-end':
				if (modelCheckStage.value === 'output') modelCheckStage.value = null;
				break;
			case 'text-start':
			case 'text-end':
				break;
			case 'reasoning-start':
				session.reasoningStartedAt.set(event.id, Date.now());
				break;
			case 'text-delta': {
				const msg = ensureCurrent(session);
				msg.content += event.delta;
				appendRenderPart(msg, { type: 'text', text: event.delta });
				break;
			}
			case 'reasoning-delta': {
				const msg = ensureCurrent(session);
				const segment = ensureReasoningSegment(session, event.id);
				segment.content += event.delta;
				msg.thinking = (msg.thinking ?? '') + event.delta;
				break;
			}
			case 'reasoning-end':
				settleReasoning(session, event.id);
				break;
			case 'tool-input-start': {
				const msg = ensureCurrent(session);
				if (msg.content && !msg.content.endsWith('\n')) msg.content += '\n';
				msg.toolCalls = msg.toolCalls ?? [];
				const existing = msg.toolCalls.find((t) => t.toolCallId === event.toolCallId);
				if (!existing) {
					msg.toolCalls.push({
						tool: event.toolName,
						toolCallId: event.toolCallId,
						state: TOOL_CALL_STATE.PENDING,
					});
					appendRenderPart(msg, { type: 'tool-call', toolCallId: event.toolCallId });
				}
				break;
			}
			case 'tool-input-delta':
				// Streaming tool input isn't rendered incrementally; the full
				// input arrives on `tool-call`. Only a call_tool call reads it, for its tool name.
				nameStreamedToolCatalogCall(session, event.toolCallId, event.delta);
				break;
			case 'tool-call': {
				// LLM finalized the call. Update input on the existing entry,
				// or push one if `tool-input-start` was missing.
				const msg = ensureCurrent(session);
				msg.toolCalls = msg.toolCalls ?? [];
				// `tool-input-start` names a tool catalog call `call_tool`. The full input names the real tool.
				session.toolCatalogInputPrefixes.delete(event.toolCallId);
				const call = resolveToolCatalogCall(event.toolName, event.input);
				const existing = msg.toolCalls.find((t) => t.toolCallId === event.toolCallId);
				if (!existing) {
					msg.toolCalls.push({
						tool: call.tool,
						toolCallId: event.toolCallId,
						input: call.input,
						state: TOOL_CALL_STATE.PENDING,
						displaySummary: summariseToolCall(call.tool, undefined, call.input),
					});
					appendRenderPart(msg, { type: 'tool-call', toolCallId: event.toolCallId });
				} else {
					existing.tool = call.tool;
					existing.input = call.input;
					existing.displaySummary = summariseToolCall(
						existing.tool,
						existing.output,
						existing.input,
					);
					if (
						existing.state !== TOOL_CALL_STATE.RUNNING &&
						existing.state !== TOOL_CALL_STATE.DONE &&
						existing.state !== TOOL_CALL_STATE.CANCELLED
					) {
						existing.state = TOOL_CALL_STATE.PENDING;
					}
				}
				break;
			}
			case 'tool-execution-start': {
				// Timing is server-measured: store the backend `startTime` verbatim
				// (no client clock) so the live duration matches the persisted one.
				const found = findToolCallById(event.toolCallId);
				if (found) {
					found.tc.startTime = event.startTime;
					if (
						found.tc.state !== TOOL_CALL_STATE.DONE &&
						found.tc.state !== TOOL_CALL_STATE.ERROR &&
						found.tc.state !== TOOL_CALL_STATE.CANCELLED
					) {
						found.tc.state = TOOL_CALL_STATE.RUNNING;
					}
				}
				break;
			}
			case 'tool-execution-end': {
				// Per-tool completion bridged from the runtime event bus. Flips a
				// concurrent tool call to its terminal state the moment it settles,
				// rather than waiting for the batched `tool-result` events. The later
				// `tool-result` still fills in the output/summary. `endTime` is the
				// server-measured settle time (no client clock).
				const found = findToolCallById(event.toolCallId);
				if (found) {
					if (
						found.tc.state !== TOOL_CALL_STATE.DONE &&
						found.tc.state !== TOOL_CALL_STATE.ERROR &&
						found.tc.state !== TOOL_CALL_STATE.SUSPENDED
					) {
						found.tc.state = event.isError ? TOOL_CALL_STATE.ERROR : TOOL_CALL_STATE.DONE;
					}
					found.tc.endTime = event.endTime;
				}
				break;
			}
			case 'tool-result': {
				const found = findToolCallById(event.toolCallId);
				if (found) {
					const toolResultEvent = event as typeof event & { canceled?: boolean };
					found.tc.output = event.output;
					// A schema rejection goes back to the model, which can retry: a failed attempt, not a failure.
					const inputRejected =
						event.isError === true && isToolInputValidationError(found.tc.tool, event.output);
					if (inputRejected) found.tc.inputRejected = true;
					const failed =
						(event.isError && !inputRejected) ||
						isFailedDelegateOutput(found.tc.tool, event.output) ||
						isPolicyRefusedToolOutput(event.output);
					found.tc.state = failed
						? TOOL_CALL_STATE.ERROR
						: toolResultEvent.canceled === true
							? TOOL_CALL_STATE.CANCELLED
							: TOOL_CALL_STATE.DONE;
					found.tc.canceled = toolResultEvent.canceled === true;
					if (event.simulation !== undefined) {
						const parsedSimulation = toolCallSimulationSchema.safeParse(event.simulation);
						if (parsedSimulation.success) {
							found.tc.simulation = parsedSimulation.data;
						}
					}
					settleRejectedToolInputs(messages.value);
					found.tc.displaySummary = summariseToolCall(found.tc.tool, event.output, found.tc.input);
					addReplyAttachments(found.msg, found.tc);
					const currentInteractive = getMessageInteractive(found.msg, event.toolCallId);
					const updated = rebuildInteractiveFromHistory(found.tc, extensions);
					if (updated && currentInteractive?.resolvedAt === undefined) {
						upsertMessageInteractive(found.msg, updated);
					}
					markMessageSuccessIfSettled(found.msg);
				}
				break;
			}
			case 'tool-call-suspended': {
				const { payload } = event;
				const found = findToolCallById(payload.toolCallId);
				// Keep the model-authored tool input intact. A delegated tool can
				// suspend with a nested approval payload that renders a different tool.
				const suspendIsRenderableInput = isApprovalSuspendInput(payload.input);
				let msg: ChatMessage;
				let tc: ToolCall;
				if (found) {
					msg = found.msg;
					tc = found.tc;
					tc.state = TOOL_CALL_STATE.SUSPENDED;
					tc.canceled = false;
					tc.output = undefined;
					tc.endTime = undefined;
					tc.displaySummary = undefined;
					tc.runId = payload.runId;
					tc.suspendPayload = payload.input;
				} else {
					msg = ensureCurrent(session);
					tc = {
						tool: payload.toolName,
						toolCallId: payload.toolCallId,
						state: TOOL_CALL_STATE.SUSPENDED,
						runId: payload.runId,
						...(suspendIsRenderableInput
							? { input: payload.input }
							: { suspendPayload: payload.input }),
					};
					msg.toolCalls = [...(msg.toolCalls ?? []), tc];
				}
				addReplyAttachments(msg, tc);
				const interactive = rebuildInteractiveFromHistory({ ...tc, output: undefined }, extensions);
				if (interactive) {
					interactive.runId = payload.runId;
					upsertMessageInteractive(msg, interactive);
					msg.status = CHAT_MESSAGE_STATUS.AWAITING_USER;
				}
				session.terminalEventReceived = true;
				break;
			}
			case 'subagent-chunk': {
				const found = findToolCallById(event.parentToolCallId);
				if (!found) break;
				found.tc.childProgress ??= emptyChildTrace();
				applyForwardedChildChunk(found.tc.childProgress, event.chunk);
				break;
			}
			case 'host-event': {
				// Keep the event on the turn. The host renders it by name; the chat
				// renders nothing for it by itself. A keyed event replaces the
				// earlier event with the same name and key, in its position, also
				// when that event is on an earlier step of the turn.
				if (event.key !== undefined && replaceKeyedHostEvent(session, event)) break;
				const msg = ensureCurrent(session);
				msg.hostEvents = [
					...(msg.hostEvents ?? []),
					{
						id: crypto.randomUUID(),
						name: event.name,
						...(event.key !== undefined ? { key: event.key } : {}),
						payload: event.payload,
					},
				];
				break;
			}
			case 'message':
				// Custom (sub-agent / app-defined) message envelope. Reserved
				// for future use; nothing renders today.
				break;
			case 'usage':
				notifyUsage(session, event.usage);
				break;
			case 'finish': {
				if (event.usage) notifyUsage(session, event.usage);
				if (event.finishReason === 'cancelled' && session.executionId) {
					settleOpenReasoning(session);
					for (const message of session.minted) {
						for (const toolCall of message.toolCalls ?? []) {
							if (isToolCallInFlight(toolCall)) markToolCallCancelled(message, toolCall);
						}
						markMessageSuccessIfSettled(message);
					}
					const notice = createStoppedMessage(session.executionId);
					if (!messages.value.some(({ id }) => id === notice.id)) messages.value.push(notice);
				}
				if (event.finishReason !== 'guardrail') break;
				const code = event.guardrail?.code;
				if (code !== undefined && parseModelGuardrailStop(code)) {
					// A stop before any text still needs a bubble so the callout has a place.
					const message = ensureCurrent(session);
					message.guardrailStopCode = code;
					rememberGuardrailStop(session, message, code);
				} else if (params.budgetCards && code !== undefined && isBudgetStopCode(code)) {
					attachBudgetNotice(session, code);
				}
				break;
			}
			case 'budget-notice': {
				if (params.budgetCards) {
					attachBudgetNotice(session, event.code, event.agentId);
				}
				break;
			}
			case 'guardrail-notice': {
				if (params.budgetCards) {
					attachGuardrailNotice(session, event.code, event.reason);
				}
				break;
			}
			case 'warning': {
				// Non-fatal run warning (e.g. an MCP server was unavailable, so its
				// tools were skipped). The run continues; surfaced as a callout.
				const warning: AgentChatWarning = {
					message: event.message,
					...(event.server !== undefined && { server: event.server }),
					...(event.code !== undefined && { code: event.code }),
				};
				if (!dismissedWarningKeys.has(warningKey(warning))) {
					warnings.value.push(warning);
				}
				break;
			}
			case 'error': {
				session.errorEmitted = true;

				if (session.silentBeforeStart && !session.executionId) {
					session.terminalEventReceived = true;

					break;
				}

				if (event.errorCode === AGENT_CHAT_ERROR_CODES.turnAlreadyRunning) {
					session.busy = true;
					isCancelling.value = false;
					stopTargetId = undefined;
					isRecovering.value = true;
					return { done: true };
				}

				if (session.stopReport && session.minted.size === 0) ensureCurrent(session);

				settleOpenReasoning(session);
				stopTurn(session);
				dropOrphanMintedBubbles(session);
				markInFlightStateFailed(session);
				if (event.errorCode === AGENT_CHAT_ERROR_CODES.agentMisconfigured) {
					fatalError.value = { message: event.message, missing: event.missing ?? [] };
				} else if (event.errorCode === AGENT_CHAT_ERROR_CODES.agentUnavailable) {
					params.onAgentUnavailable?.();
				} else if (isServerBusyCode(event.errorCode)) {
					const rejectedMessage =
						session.userMessage && !session.queueId && !session.executionId
							? session.userMessage
							: undefined;
					// The send of a message that n8n never accepted ends as busy, so that
					// its caller keeps the text for a new try.
					if (rejectedMessage) session.busy = true;
					serverBusy.value = {
						code: event.errorCode,
						// Only a message that the user typed is still in the composer.
						draftKept: rejectedMessage !== undefined && !sentOutsideComposer.has(rejectedMessage),
						retryAt: Date.now() + (event.retryAfterSeconds ?? 0) * TIME.SECOND,
					};
				} else if (session.userMessage && !session.executionId) {
					showError(new Error(event.message), locale.baseText('agents.chat.queue.sendError'));
				} else {
					messages.value.push(
						reactive<ChatMessage>({
							id: crypto.randomUUID(),
							role: 'assistant',
							content: event.message,
							toolCalls: [],
							status: CHAT_MESSAGE_STATUS.ERROR,
							errorNotice: true,
						}),
					);
				}
				session.terminalEventReceived = true;
				notifyUsage(session, undefined, true);
				break;
			}
			case 'done':
				notifyUsage(session, undefined, true);
				if (session.stopReport && session.minted.size === 0) ensureCurrent(session);
				if (event.executionId === activeExecutionId.value) activeExecutionId.value = null;
				settleOpenReasoning(session);
				stopTurn(session);
				if (event.executionId) {
					for (const msg of session.minted) {
						msg.executionId = event.executionId;
					}
					// Notices attached before `accepted` are keyed by message id; rekey
					// them so the history refresh can match the persisted turn.
					const forTarget = pendingBudgetNotices.get(session.target);
					if (forTarget) {
						for (const msg of session.minted) {
							const entry = forTarget.get(msg.id);
							if (!entry) continue;
							forTarget.delete(msg.id);
							forTarget.set(event.executionId, entry);
						}
					}
					// Stops attached before `accepted` are keyed by message id.
					const guardrailStops = pendingGuardrailStops.get(session.target);
					if (guardrailStops) {
						for (const msg of session.minted) {
							const entry = guardrailStops.get(msg.id);
							if (!entry) continue;
							guardrailStops.delete(msg.id);
							guardrailStops.set(event.executionId, entry);
						}
					}
				}
				session.terminalEventReceived = true;
				return { done: true };
			default:
				break;
		}

		return undefined;
	}

	function notifyUsage(session: StreamSession, usage?: AgentTokenUsage, complete = false): void {
		const sessionId = session.sessionId;
		if (!sessionId || !session.executionId) return;
		if (complete) session.usageComplete = true;
		params.onUsageUpdated?.({
			sessionId,
			executionId: session.executionId,
			usage,
			complete: session.usageComplete === true,
		});
	}

	function detachExcessWaitingStreams(): void {
		let waiting = 0;
		for (const [controller, session] of streams) {
			if (!session.queueId || session.executionId || controller.signal.aborted) continue;
			// Leave HTTP/1.1 connections available for controls and history recovery.
			if (++waiting > MAX_WAITING_STREAMS) controller.abort();
		}
	}

	async function handleDelayedExecutionStart(
		event: Extract<AgentSseEvent, { type: 'execution-started' }>,
		session: StreamSession,
	): Promise<{ done?: boolean } | undefined> {
		const isCurrent = () =>
			!disposed && !session.controller.signal.aborted && session.target === targetKey();
		for (let attempt = 0; attempt < MAX_START_VALIDATION_ATTEMPTS && isCurrent(); attempt++) {
			const ownershipAtStart = ownershipVersion;
			// The running execution is the newest turn, so the newest page is enough.
			const history = await getChatMessages(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				event.sessionId,
				channel.value,
				{ limit: 1 },
			).catch(() => undefined);
			if (!isCurrent()) break;
			// Timeline updates do not invalidate execution ownership.
			if (ownershipAtStart !== ownershipVersion) continue;
			if (history?.activeExecutionId !== event.executionId) break;
			// The buffered stream replays this execution from the start.
			messages.value = messages.value.filter(
				(message) => message.executionId !== event.executionId,
			);
			return handleEvent(event, session);
		}
		session.controller.abort();
		return { done: true };
	}

	async function consumeStream(
		response: Response,
		session: StreamSession,
		signal: AbortSignal,
	): Promise<void> {
		if (!response.body) return;
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';

		try {
			readerLoop: while (true) {
				const { done, value } = await reader.read();
				if (done || signal.aborted || disposed || session.target !== targetKey()) break;
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';

				for (const line of lines) {
					if (!line.startsWith('data: ')) continue;
					const raw = line.slice(6);
					let event: AgentSseEvent;
					try {
						event = JSON.parse(raw) as AgentSseEvent;
					} catch {
						continue;
					}
					params.onStreamEvent?.(event);
					const result =
						event.type === 'execution-started' && session.needsStartValidation
							? await handleDelayedExecutionStart(event, session)
							: handleEvent(event, session);
					if (result?.done) {
						break readerLoop;
					}
				}
			}
		} finally {
			reader.releaseLock();
		}
	}

	function finalizeStream(session: StreamSession): void {
		if (abortController.value === session.controller) modelCheckStage.value = null;
		settleOpenReasoning(session);
		stopTurn(session);
		for (const msg of session.minted) {
			if (msg.status === CHAT_MESSAGE_STATUS.STREAMING) msg.status = CHAT_MESSAGE_STATUS.SUCCESS;
			// Defensive: if the stream completed (`done`) while tool calls are
			// still `pending`/`running`, their terminal events never arrived
			// (e.g. backend emitted `done` before per-tool `tool-execution-end`,
			// or the events were dropped). Settle them so the UI stops pulsing
			// and Stop hides — the run is over and the agent is responsive.
			for (const toolCall of msg.toolCalls ?? []) {
				if (isToolCallInFlight(toolCall) && toolCall.state !== TOOL_CALL_STATE.SUSPENDED) {
					toolCall.state = TOOL_CALL_STATE.DONE;
				}
			}
		}
		settleRejectedToolInputs(messages.value);
	}

	type StreamOutcome = 'completed' | 'failed' | 'aborted' | 'busy' | 'detached';

	async function postAndConsume(
		url: string,
		body: Record<string, unknown>,
		onAccepted?: (queueId?: string) => void,
		userMessage?: ChatMessage,
		waitForStart = false,
	): Promise<{ outcome: StreamOutcome }> {
		const controller = new AbortController();
		const session: StreamSession = {
			controller,
			userMessage,
			silentBeforeStart: waitForStart,
			target: targetKey(),
			onAccepted,
			errorEmitted: false,
			terminalEventReceived: false,
			minted: new Set(),
			reasoningStartedAt: new Map(),
			openReasoning: new Map(),
			toolCatalogInputPrefixes: new Map(),
		};
		streams.set(controller, session);

		if (!userMessage && !waitForStart) {
			isStreamOpen.value = true;
			streamVersion++;
			abortController.value = controller;
		}

		let settleStream: (() => void) | undefined;
		streamSettlements.set(
			controller,
			new Promise<void>((resolve) => {
				settleStream = resolve;
			}),
		);
		const isCurrent = () => !disposed && session.target === targetKey();

		try {
			const browserId = localStorage.getItem('n8n-browserId') ?? '';
			const response = await fetch(url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'browser-id': browserId },
				credentials: 'include',
				body: JSON.stringify(body),
				signal: controller.signal,
			});
			if (!isCurrent() || controller.signal.aborted) return { outcome: 'aborted' };
			if (!response.ok || !response.body) {
				handleEvent(
					{ type: 'error', message: response.statusText || 'Failed to reach agent' },
					session,
				);
				return { outcome: 'failed' };
			}
			await consumeStream(response, session, controller.signal);
			if (!isCurrent() || controller.signal.aborted) return { outcome: 'aborted' };
			if (session.busy) return { outcome: 'busy' };
			if (!session.terminalEventReceived) {
				if (session.userMessage && !session.queueId && !session.executionId)
					showError(
						new Error('Stream closed before acceptance'),
						locale.baseText('agents.chat.queue.sendError'),
					);
				if (abortController.value === controller) isRecovering.value = true;
				return { outcome: 'detached' };
			}
			finalizeStream(session);
			if (!session.errorEmitted) session.onAccepted?.();
			return { outcome: session.errorEmitted ? 'failed' : 'completed' };
		} catch (error) {
			if (!isCurrent() || controller.signal.aborted) return { outcome: 'aborted' };
			if (session.errorEmitted) return { outcome: 'failed' };
			if (session.userMessage && !session.queueId && !session.executionId)
				showError(error, locale.baseText('agents.chat.queue.sendError'));
			// A lost response cannot tell us whether the server accepted or finished the turn.
			if (abortController.value === controller) isRecovering.value = true;
			return { outcome: 'detached' };
		} finally {
			streams.delete(controller);
			if (abortController.value === controller) {
				if (session.terminalEventReceived && session.executionId === activeExecutionId.value)
					activeExecutionId.value = null;
				clearTimeout(stopAcceptanceTimer);
				abortController.value = null;
				isStreamOpen.value = false;
			}
			streamSettlements.delete(controller);
			settleStream?.();
			if (isCurrent()) {
				if (session.executionId) streamVersion++;
				if (
					session.userMessage ||
					session.executionId ||
					refreshAfterStream ||
					isRecovering.value
				) {
					refreshAfterStream = false;
					refreshHistoryFromPush();
				} else if (isCancelling.value && !activeExecutionId.value) {
					isCancelling.value = false;
				}
			}
		}
	}

	async function requestTaskStop(planId: string | null): Promise<void> {
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;

		if (!threadId) throw new Error('Session not found');

		const url = `${agentChatBaseUrl(rootStore.restApiContext, params.projectId.value, params.agentId.value, channel.value)}/${encodeURIComponent(threadId)}/task-cancellation/stream`;
		await new Promise<void>((resolve, reject) => {
			void postAndConsume(url, { planId }, () => resolve(), undefined, true).then(({ outcome }) => {
				if (outcome === 'completed') resolve();
				else reject(new Error('Could not confirm the stop request'));
			}, reject);
		});
	}

	async function streamChat(
		message: string,
		files?: File[],
		onAccepted?: (queueId?: string) => void,
		userMessage?: ChatMessage,
		clientContext?: Record<string, unknown>,
		scheduleTest?: AgentScheduleTest,
	) {
		const target = targetKey();
		const baseUrl = agentChatBaseUrl(
			rootStore.restApiContext,
			params.projectId.value,
			params.agentId.value,
			channel.value,
		);
		const body: Record<string, unknown> = { message };
		const sessionId = params.continueSessionId?.value ?? acceptedSessionId.value;
		const newSession = params.newSession?.value === true && sessionId !== acknowledgedSessionId;
		// The backend rejects a `projectId` that differs from an existing thread's project
		// (e.g. after a move), so send it only when this request creates the session.
		const url =
			channel.value === 'system' && (!sessionId || newSession)
				? `${baseUrl}?projectId=${encodeURIComponent(params.projectId.value)}`
				: baseUrl;
		let accepted = onAccepted;
		if (sessionId) {
			body.sessionId = sessionId;
			body.messageId = userMessage?.id;
			if (newSession) body.newSession = true;
			// The server accepts a task test only as the first message of a new session.
			if (newSession && scheduleTest) {
				body.testTaskId = scheduleTest.taskId;
				// Lock the session only once the server takes the test. The pending
				// prompt is consumed at the same time, so it cannot move to a new session.
				accepted = (queueId) => {
					if (target === targetKey()) sessionTestTaskId.value = scheduleTest.taskId;
					onAccepted?.(queueId);
				};
			}
		}
		if (channel.value === 'chat' && params.chatMode?.value) {
			body.mode = params.chatMode.value;
		}
		if (clientContext) body.clientContext = clientContext;
		if (files?.length) {
			body.attachments = await Promise.all(
				files.map(async (file) => {
					const encoded = await convertFileToBinaryData(file);
					// Browsers report an empty type for unrecognized extensions; the
					// backend requires a non-empty mime type and sniffs the real one.
					return {
						fileName: file.name,
						mimeType: encoded.mimeType || 'application/octet-stream',
						data: encoded.data,
					};
				}),
			);
		}
		if (disposed || target !== targetKey()) return { outcome: 'aborted' };
		const result = await postAndConsume(url, body, accepted, userMessage);
		if (
			newSession &&
			params.newSession?.value === true &&
			sessionId &&
			sessionId === params.continueSessionId?.value &&
			sessionId !== acknowledgedSessionId
		) {
			await refreshHistory({ silent: true });
		}
		return result;
	}

	/**
	 * Resume a suspended interaction via `chat/resume`, re-entering the same
	 * SSE handler. The `runId` is required — it comes from the original
	 * `tool-call-suspended` chunk (live) or from the `openSuspensions` sidecar
	 * applied during history reload.
	 *
	 * The UI updates optimistically, then reconciles with persisted history if
	 * the resume fails, falling back to the previous card state if history is unavailable.
	 */
	async function resume(payload: ResumePayload, onAccepted?: () => void): Promise<'sent' | 'busy'> {
		// A card shows when its tool suspends, a moment before the server ends the
		// response of that turn. An answer in that moment waits for the response to end.
		const controller = abortController.value;
		const endedTurn =
			controller && streams.get(controller)?.terminalEventReceived
				? streamSettlements.get(controller)
				: undefined;
		if ((isStreaming.value && !endedTurn) || isCancelling.value) return 'busy';

		const isCancellation = 'cancelled' in payload;
		const text = isCancellation ? payload.text.trim() : '';
		if (isCancellation && !text) return 'busy';

		const found = findToolCallById(payload.toolCallId);
		const snapshot = found
			? {
					tc: found.tc,
					prevState: found.tc.state,
					prevOutput: found.tc.output,
					prevCanceled: found.tc.canceled,
					prevSummary: found.tc.displaySummary,
					msg: found.msg,
					prevStatus: found.msg.status,
					prevInteractive: found.msg.interactive,
					prevInteractives: found.msg.interactives ? [...found.msg.interactives] : undefined,
				}
			: null;
		let optimisticUserMessageId: string | undefined;

		if (found) {
			if (isCancellation) {
				found.tc.state = TOOL_CALL_STATE.CANCELLED;
				found.tc.canceled = true;
				const interactive = getMessageInteractive(found.msg, payload.toolCallId);
				if (interactive) {
					upsertMessageInteractive(found.msg, {
						...interactive,
						resolvedAt: Date.now(),
						cancelled: true,
					});
				}
			} else {
				found.tc.state = TOOL_CALL_STATE.DONE;
				found.tc.canceled = false;
				found.tc.output = payload.resumeData;
				found.tc.displaySummary = summariseToolCall(
					found.tc.tool,
					payload.resumeData,
					found.tc.input,
				);
				const updated = rebuildInteractiveFromHistory(found.tc, extensions);
				if (updated?.toolName === APPROVAL_TOOL_NAME) {
					const approved = approvalDecisionOf(payload.resumeData);
					if (approved !== undefined) updated.resolvedValue = { approved };
				}
				if (updated) upsertMessageInteractive(found.msg, updated);
			}
			markMessageSuccessIfSettled(found.msg);
		}

		const resumeData: unknown = isCancellation
			? ({
					_type: 'agent.cancellation',
					message: text,
				} satisfies CancellationResumeData)
			: payload.resumeData;

		if (isCancellation) {
			optimisticUserMessageId = crypto.randomUUID();
			fatalError.value = null;
			messages.value.push({
				id: optimisticUserMessageId,
				role: 'user',
				content: text,
				status: 'success',
				continuesRun: true,
				createdAt: Date.now(),
			});
		}

		let taken = false;
		if (endedTurn) {
			const target = targetKey();
			await endedTurn;
			if (disposed || target !== targetKey()) return 'busy';
			// Another answer or a stop can take the turn during the wait.
			taken = isStreaming.value || isCancelling.value;
		}

		const url = `${agentChatBaseUrl(rootStore.restApiContext, params.projectId.value, params.agentId.value, channel.value)}/resume`;
		const outcome = taken
			? 'busy'
			: (
					await postAndConsume(
						url,
						{ runId: payload.runId, toolCallId: payload.toolCallId, resumeData },
						onAccepted,
					)
				).outcome;
		let reconciled = false;
		if (outcome === 'failed' || outcome === 'busy') {
			reconciled = await refreshHistory();
		}
		if (
			(outcome === 'failed' || outcome === 'busy') &&
			!reconciled &&
			!activeExecutionId.value &&
			snapshot
		) {
			snapshot.tc.state = snapshot.prevState;
			snapshot.tc.output = snapshot.prevOutput;
			snapshot.tc.canceled = snapshot.prevCanceled;
			snapshot.tc.displaySummary = snapshot.prevSummary;
			snapshot.msg.status = snapshot.prevStatus;
			if (snapshot.prevInteractives) {
				setMessageInteractives(snapshot.msg, snapshot.prevInteractives);
			} else if (snapshot.prevInteractive) {
				setMessageInteractives(snapshot.msg, [snapshot.prevInteractive]);
			} else {
				setMessageInteractives(snapshot.msg, []);
			}
		}
		if (
			optimisticUserMessageId &&
			(outcome === 'busy' || (outcome === 'failed' && !reconciled && !activeExecutionId.value))
		) {
			messages.value = messages.value.filter((m) => m.id !== optimisticUserMessageId);
		}
		return outcome === 'busy' ? 'busy' : 'sent';
	}

	async function cancelAndSteer(text: string, onAccepted?: () => void): Promise<'sent' | 'busy'> {
		// Steering answers the card the user is looking at — the one on the current
		// turn, and never a waiting card, which only the workflow or a deliberate
		// click may end. The chat input gates this too, but the rule belongs with
		// the resume it would send.
		const openInteractive = findTailSteerableInteractive(messages.value);
		if (!openInteractive?.runId) return 'busy';

		return await resume(
			{
				runId: openInteractive.runId,
				toolCallId: openInteractive.toolCallId,
				cancelled: true,
				text,
			},
			onAccepted,
		);
	}

	/**
	 * `clientContext` is per-message context that a system agent's provider reads.
	 * The request body carries it only when it is set. `scheduleTest` makes the first
	 * message of a new Preview session a test of that schedule.
	 */
	async function sendMessage(
		text: string,
		files?: File[],
		onAccepted?: (queueId?: string) => void,
		clientContext?: Record<string, unknown>,
		scheduleTest?: AgentScheduleTest,
		/** False when a host sends the text, so that it is not in the composer. */
		fromComposer = true,
	): Promise<'sent' | 'busy'> {
		const trimmed = text.trim();
		if ((!trimmed && !files?.length) || isSubmitting.value || isLoadingHistory.value) return 'busy';
		isSubmitting.value = true;
		const submission = ++submissionVersion;
		const target = targetKey();
		const references = params.messageReferences?.(clientContext);
		const userMessage: ChatMessage = {
			id: crypto.randomUUID(),
			role: 'user',
			content: trimmed,
			status: 'success',
			createdAt: Date.now(),
			attachments: files?.map((file) => ({
				fileName: file.name,
				mimeType: resolveFileMimeType(file.name, file.type) || 'application/octet-stream',
				sizeBytes: file.size,
				file,
			})),
			...(references?.length ? { references } : {}),
		};
		if (!fromComposer) sentOutsideComposer.add(userMessage);
		// Nothing waits ahead of the first message of a new session, so its run starts
		// right away. The message shows now, not when the run starts.
		if (params.newSession?.value === true && messages.value.length === 0) {
			earlySend.value = { message: userMessage };
			messages.value.push(userMessage);
		}
		return await new Promise<'sent' | 'busy'>((resolve) => {
			let released = false;
			let detached = false;
			const release = (outcome: 'sent' | 'busy' = 'sent') => {
				if (released) return;
				released = true;
				if (submission === submissionVersion) isSubmitting.value = false;
				resolve(outcome);
			};
			void streamChat(
				trimmed,
				files,
				(queueId) => {
					onAccepted?.(queueId);
					release();
				},
				userMessage,
				clientContext,
				scheduleTest,
			)
				.then(({ outcome }) => {
					detached = outcome === 'detached';
					release(outcome === 'busy' ? 'busy' : 'sent');
				})
				.catch((error: unknown) => {
					if (!disposed && target === targetKey())
						showError(error, locale.baseText('agents.chat.queue.sendError'));
				})
				.finally(() => {
					// A send that did not start a run shows what history and the queue hold.
					// An accepted message whose stream dropped still runs, so it stays until
					// history holds it.
					const early = earlySend.value;
					if (early?.message === userMessage && !(detached && early.queueId)) {
						earlySend.value = undefined;
						const index = indexOfMessage(userMessage);
						if (index >= 0) messages.value.splice(index, 1);
						// The queue list hid the accepted message while the chat showed it.
						if (early.queueId) void refreshQueue();
					}
					release();
				});
		});
	}

	function dismissFatalError(): void {
		fatalError.value = null;
	}

	function dismissServerBusy(): void {
		serverBusy.value = null;
	}

	function dismissWarning(index: number): void {
		const warning = warnings.value[index];
		if (!warning) return;
		const dismissedKey = warningKey(warning);
		dismissedWarningKeys.add(dismissedKey);
		warnings.value = warnings.value.filter((item) => warningKey(item) !== dismissedKey);
	}

	function detachStream(): void {
		clearTimeout(stopAcceptanceTimer);
		abortController.value = null;
		isStreamOpen.value = false;
		isSubmitting.value = false;
		submissionVersion++;
		for (const controller of streams.keys()) controller.abort();
	}

	function retainStopUntilAcceptance(): void {
		isCancelling.value = true;
		const controller = abortController.value;
		if (!controller) return;
		stopAcceptanceTimer = setTimeout(() => {
			if (controller !== abortController.value || !isCancelling.value || activeExecutionId.value)
				return;
			isRecovering.value = true;
			detachStream();
		}, STOP_ACCEPTANCE_TIMEOUT_MS);
	}

	function reconcileStop(): void {
		const executionId = activeExecutionId.value;
		if (!executionId || (stopTargetId && stopTargetId !== executionId)) {
			isCancelling.value = false;
			stopTargetId = undefined;
			return;
		}
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (threadId) void requestExecutionStop(executionId, threadId);
	}

	async function requestExecutionStop(executionId: string, threadId: string): Promise<void> {
		if (stopTargetId === executionId) return;
		stopTargetId = executionId;
		const target = targetKey();
		try {
			const { cancelRequested } = await cancelAgentChatExecution(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				threadId,
				executionId,
				channel.value,
			);
			if (!cancelRequested && target === targetKey() && stopTargetId === executionId) {
				isCancelling.value = false;
				stopTargetId = undefined;
			}
		} catch (error) {
			if (!disposed && target === targetKey() && stopTargetId === executionId) {
				isCancelling.value = false;
				stopTargetId = undefined;
				showError(error, locale.baseText('agents.chat.stop.error'));
			}
		} finally {
			if (!disposed && target === targetKey()) refreshHistoryFromPush();
		}
	}

	async function stopGenerating(): Promise<void> {
		if (isCancelling.value) return;
		const executionId = activeExecutionId.value;
		const threadId = params.continueSessionId?.value ?? acceptedSessionId.value;
		if (executionId && threadId) {
			isCancelling.value = true;
			await requestExecutionStop(executionId, threadId);
			return;
		}

		const openSuspension = findOpenSuspension();
		if (!openSuspension) {
			if (isStreaming.value) retainStopUntilAcceptance();
			else settleStaleInFlightToolCalls();
			return;
		}

		isCancelling.value = true;
		const controller = abortController.value;
		const settlement = controller ? streamSettlements.get(controller) : undefined;
		try {
			const { cancelled } = await cancelAgentChatRun(
				rootStore.restApiContext,
				params.projectId.value,
				params.agentId.value,
				openSuspension.runId,
				channel.value,
			);
			if (cancelled) markRunCancelled(openSuspension.runId);
			else await refreshHistory();
		} catch (error) {
			await refreshHistory();
			showError(error, locale.baseText('agents.chat.stop.error'));
		} finally {
			controller?.abort();
			await settlement;
			isCancelling.value = false;
		}
	}

	return {
		capabilities,
		sessionTestTaskId: readonly(sessionTestTaskId),
		queuedMessages,
		canSteer,
		steeringQueueIds,
		steerQueuedMessage,
		removingQueueIds,
		removeQueuedMessage,
		updateQueuedMessage,
		isReorderingQueue,
		reorderQueuedMessage,
		isSubmitting,
		isLoadingHistory,
		hasOlderMessages,
		loadOlderMessages,
		getFullHistory,
		messages,
		isStreaming,
		isStreamAttached: computed(() => isStreamOpen.value),
		activeExecutionId,
		isCancelling,
		messagingState,
		fatalError,
		warnings,
		serverBusy,
		dismissServerBusy,
		loadHistory,
		refresh,
		clearHistory,
		clearBudgetNotices,
		sendMessage,
		requestTaskStop,
		stopGenerating,
		detachStream,
		resume,
		cancelAndSteer,
		dismissFatalError,
		dismissWarning,
	};
}
