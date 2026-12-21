import {
	type AgentMessageAuthor,
	type APPROVAL_TOOL_NAME,
	type AgentBackgroundJobSignal,
	type CloudBrowserApproval,
	type CloudBrowserSavedLoginResume,
	type GuardrailRouteFailureReason,
	type InstanceAiApprovalAskReason,
	type N8N_CHAT_ACTION_TOOL_NAME,
	type ToolCallSimulation,
	type WAIT_TOOL_NAME,
} from '@n8n/api-types';

import type { N8nChatInteractionInput, N8nChatResumeValue } from './n8nChatInteraction';

import type {
	ChatMessageRole,
	ChatMessageStatus,
	INTERACTION_EXTENSION_TOOL_NAME,
	ToolCallState,
} from './constants';

export type { ChatMessageRole, ChatMessageStatus, ToolCallState };

export interface ThinkingSegment {
	id: string;
	content: string;
	startTime?: number;
	endTime?: number;
}

export interface ToolCall {
	tool: string;
	toolCallId: string;
	input?: unknown;
	output?: unknown;
	canceled?: boolean;
	/** The input did not match the tool schema. The model got the error and can retry. */
	inputRejected?: boolean;
	state: ToolCallState;
	/** Run id for a currently suspended call, used to cancel non-card HITL waits. */
	runId?: string;
	/** Epoch ms when the tool started executing (live: client clock; reload: recorded). */
	startTime?: number;
	/** Epoch ms when the tool settled. Absent while still running. */
	endTime?: number;
	/**
	 * One-line answer label rendered next to the tool name in
	 * `AgentChatActivity`. Set when an interactive tool resolves so the user
	 * sees what they picked (e.g. "Slack") instead of just "ask_user".
	 */
	displaySummary?: string;
	/**
	 * Raw suspend payload from `tool-call-suspended`. Kept separate from the
	 * model-authored tool input because delegated tools can surface a nested
	 * approval for a child tool.
	 */
	suspendPayload?: unknown;
	/** Live progress of a delegated child, streamed while the delegation runs
	 *  and restored from history when a `childTrace` was persisted on the
	 *  parent's execution timeline. */
	childProgress?: {
		text: string;
		reasoningSegments: ThinkingSegment[];
		steps: Array<{ toolCallId: string; toolName: string; running: boolean }>;
	};
	/** How the tool call ran in a test run (safe testing). */
	simulation?: ToolCallSimulation;
}

interface InteractivePayloadBase {
	toolCallId: string;
	/**
	 * Run id of the suspended turn — required to resume the interactive tool
	 * call. Set on live `tool-call-suspended` chunks and re-attached to
	 * suspended cards by `applyOpenSuspensions` after a history reload.
	 * Absent on cards rebuilt from raw history (the runId only arrives via
	 * the sidecar) and on already-resolved cards (no resume possible).
	 */
	runId?: string;
	/** Wall-clock timestamp when the user submitted; absent when card is open. */
	resolvedAt?: number;
	/** Set when the tool was cancelled via a steering message rather than answered. */
	cancelled?: boolean;
}

export interface ApprovalInput {
	type: 'approval';
	toolName: string;
	displayName?: string;
	description?: string;
	supportsSessionApproval?: boolean;
	args: unknown;
	/** Why the "Approve for me" mode of the n8n Assistant showed the card. */
	askReason?: InstanceAiApprovalAskReason;
	/** Set on a card of a cloud browser tool. The card words its text from it. */
	cloudBrowser?: CloudBrowserApproval;
}

export interface ApprovalResume {
	approved: boolean;
	scope?: 'once' | 'session';
}

/** What an approval card sends. The saved-login card sends a decision, not `approved`. */
export type ApprovalCardResume = ApprovalResume | CloudBrowserSavedLoginResume;

/**
 * Discriminated union describing the interactive card that a suspended tool call
 * renders in the chat. `toolName` is the discriminant.
 */
export type InteractivePayload =
	| (InteractivePayloadBase & {
			toolName: typeof APPROVAL_TOOL_NAME;
			input: ApprovalInput;
			resolvedValue?: ApprovalResume;
	  })
	| (InteractivePayloadBase & {
			toolName: typeof N8N_CHAT_ACTION_TOOL_NAME;
			input: N8nChatInteractionInput;
			resolvedValue?: N8nChatResumeValue;
	  })
	/**
	 * A workflow tool parked on a Wait node. Same card contract as a chat card —
	 * it reuses that renderer — but it is not a question, so typing must not
	 * cancel and steer it (see `AgentChatPanel`).
	 */
	| (InteractivePayloadBase & {
			toolName: typeof WAIT_TOOL_NAME;
			input: N8nChatInteractionInput;
			resolvedValue?: N8nChatResumeValue;
	  })
	/**
	 * A card of a host-provided extension (`AgentsChatInteractionExtension`).
	 * The extension parses the input and renders the card. The card has no
	 * resolved value: the chat hides an answered card, and the chat does not
	 * keep the resume data, so a reload could not restore it.
	 */
	| (InteractivePayloadBase & {
			toolName: typeof INTERACTION_EXTENSION_TOOL_NAME;
			extensionKey: string;
			input: unknown;
			resolvedValue?: never;
	  });

export type AgentsChatInteraction = InteractivePayload;

/**
 * The parts of a message in the order the agent made them. Reasoning and tool
 * calls point at `thinkingSegments` and `toolCalls`.
 */
export type ChatMessageRenderPart =
	| { type: 'text'; text: string }
	| { type: 'interactive'; toolCallId: string }
	| { type: 'reasoning'; segmentId: string }
	| { type: 'tool-call'; toolCallId: string };

export interface ChatMessageAttachment {
	fileName: string;
	mimeType: string;
	sizeBytes?: number;
	/** Server attachment id — set on history-loaded attachments; used to build the download URL. */
	fileId?: string;
	/** Local file backing the optimistic echo of a just-sent message (no fileId yet). */
	file?: File;
}

/**
 * A custom typed event that the system-agent provider sends for the host of
 * the chat. A keyed re-emit replaces the earlier event with the same `name`
 * and `key` in place, in the same message or in the same tool run.
 */
export interface AgentsChatHostEvent {
	/** Set by the chat for each event of a message. The server sends no id. */
	id: string;
	name: string;
	payload: unknown;
	/**
	 * Set when the provider emits the event with a key, which makes the event
	 * updatable. A later event with the same name and key replaces it.
	 */
	key?: string;
}

export interface AgentsChatMessage {
	stopReport?: boolean;
	backgroundJobSignal?: AgentBackgroundJobSignal;
	id: string;
	role: ChatMessageRole;
	content: string;
	/** Chat platform user who wrote a user turn in a shared integration thread. */
	author?: AgentMessageAuthor;
	renderParts?: ChatMessageRenderPart[];
	thinkingSegments?: ThinkingSegment[];
	/** Legacy aggregate kept for messages created before timed segments were added. */
	thinking?: string;
	toolCalls?: ToolCall[];
	status?: ChatMessageStatus;
	/**
	 * Set on the message that shows the error of a failed run. The chat shows
	 * only this message in the error style. A reply that the failure cut off
	 * also has the `error` status, but it keeps the normal style.
	 */
	errorNotice?: boolean;
	interactives?: InteractivePayload[];
	interactive?: InteractivePayload;
	attachments?: ChatMessageAttachment[];
	/**
	 * Resources that a user turn sent, for example mentioned workflows. The chat
	 * host gives them for a message it sends, and a system agent gives them in
	 * the history. The chat host owns the shape and shows them.
	 */
	references?: unknown[];
	/** Persisted agent execution id for this turn (history parse or live SSE `done`). */
	executionId?: string;
	/**
	 * Live only. Set on a user message that continues the running agent run, a
	 * steering message or a cancelled approval with text. It does not start a new turn.
	 */
	continuesRun?: boolean;
	/** Epoch ms when this turn was sent. Drives the chat's timestamp dividers. */
	createdAt?: number;
	/** Epoch ms when the agent started to work on this turn. */
	turnStartedAt?: number;
	/** Epoch ms when the agent stopped working on this turn. Absent while it runs. */
	turnStoppedAt?: number;
	/** Live preview only. Budget stop or alert cards for this turn. */
	budgetNotices?: Array<{
		id: string;
		code: 'budget.monthly' | 'budget.session' | 'budget.alert' | 'budget.credits';
		agentId?: string;
	}>;
	/** Live preview only. Review requests of this turn that did not reach a reviewer. */
	guardrailNotices?: Array<{
		id: string;
		code: string;
		reason: GuardrailRouteFailureReason;
	}>;
	/**
	 * Stop code when a model guardrail ended this turn (`guardrail.<kind>.<id>`).
	 * The chat shows the guardrail callout. Budget codes stay on `budgetNotices`.
	 */
	guardrailStopCode?: string;
	/** Host events of this turn, in arrival order. Host extensions render them. */
	hostEvents?: AgentsChatHostEvent[];
}

export type ChatMessage = AgentsChatMessage;
