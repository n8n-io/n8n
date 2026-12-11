import type {
	AgentApproval,
	AgentIntegrationConfig,
	N8N_CHAT_INTEGRATION_TYPE,
	RichCardComponentType,
} from '@n8n/api-types';
import type { z } from 'zod';

import type { IntegrationErrorCode } from './integration-error-codes';

export type IntegrationMessageTarget =
	| {
			type: 'thread';
			threadId: string;
			channelId?: string;
			userId?: string;
	  }
	| {
			type: 'channel';
			channelId: string;
			threadId?: string;
	  }
	| {
			type: 'dm';
			userId: string;
			threadId?: string;
	  };

/**
 * Whether the latest inbound message expects a reply. Only when 'optional'
 * may the agent end the turn silently via the `do_not_respond` action.
 * Each platform decides which messages are 'optional' (see
 * `AgentChatIntegration.getReplyExpectation`).
 */
export type ReplyExpectation = 'required' | 'optional';

export const CONVERSATION_TOOL_NAMES = ['do_not_respond'] as const;
export type ConversationToolName = (typeof CONVERSATION_TOOL_NAMES)[number];

export interface TelegramMessageAttachmentContext {
	type: 'image' | 'file' | 'video' | 'audio';
	file_id: string;
	file_unique_id?: string;
}

/** Allow-listed platform data from the inbound message. */
export type IntegrationPlatformMessageContext = {
	type: 'telegram';
	chat_id: string;
	message_id: string;
	message_thread_id?: string;
	attachments: TelegramMessageAttachmentContext[];
};

export interface IntegrationMessageContext {
	integrationConnectionId: string;
	platform: string;
	target: IntegrationMessageTarget;
	messageId?: string;
	interactingUserId?: string;
	agentUserId?: string;
	platformMessage?: IntegrationPlatformMessageContext;
	subject?: IntegrationMessageSubject;
	replyExpectation?: ReplyExpectation;
	/** Inbound target whose automatic reply is controlled by `replyExpectation`. */
	replyTarget?: IntegrationMessageTarget;
	replyMessageId?: string;
	/** Files that respond queued for the final reply of a run. */
	queuedFiles?: { runId: string; fileIds: string[] };
	updatedAt: string;
}

export interface IntegrationMessageSubject {
	type: string;
	id: string;
	title?: string;
	description?: string;
	url?: string;
	status?: string;
	/** The project the subject belongs to, when the platform reports one. */
	projectId?: string;
	/** The team the subject belongs to, when the platform reports one. */
	teamId?: string;
	labels?: string[];
	assignee?: IntegrationSubjectPerson;
	author?: IntegrationSubjectPerson;
}

export interface IntegrationSubjectPerson {
	id: string;
	name: string;
}

/**
 * Source of a tool connection: a configured integration, or the implicit
 * preview chat channel injected per run.
 */
export type IntegrationToolConnectionSource =
	| AgentIntegrationConfig
	| { type: typeof N8N_CHAT_INTEGRATION_TYPE; credentialId?: undefined };

export type IntegrationContextQuery =
	| 'get_current_message_context'
	| 'get_current_subject'
	| 'get_current_user'
	| 'get_current_channel_info'
	| 'get_user'
	| 'get_channel_info'
	| 'search_users'
	| 'search_channels'
	| 'get_team'
	| 'search_teams'
	| 'get_project'
	| 'search_projects'
	| 'search_labels'
	| 'search_issue_states'
	| 'get_issue'
	| 'search_issues'
	| 'list_templates';

export type IntegrationAction =
	| 'respond'
	| 'do_not_respond'
	| 'send_dm'
	| 'send_channel_message'
	| 'edit_message'
	| 'add_reaction'
	| 'create_issue'
	| 'update_issue'
	| 'create_comment'
	| 'send_template';

export interface IntegrationToolOperationDefinition<Name extends string = string> {
	name: Name;
	inputSchema: z.ZodType;
	description: string;
}

export type IntegrationContextQueryDefinition =
	IntegrationToolOperationDefinition<IntegrationContextQuery>;

export type IntegrationActionDefinition = IntegrationToolOperationDefinition<IntegrationAction> & {
	/**
	 * The action reaches outside the conversation the agent was addressed in.
	 * These are the actions a channel pre-selects when approval is turned on.
	 */
	sensitive?: boolean;
};

export interface IntegrationToolConnectionDescriptor {
	agentId?: string;
	integration: IntegrationToolConnectionSource;
	integrationConnectionId: string;
	contextToolName: string;
	actionToolName: string;
	contextQueries: IntegrationContextQuery[];
	actions: IntegrationAction[];
	contextToolDefinitions: IntegrationContextQueryDefinition[];
	actionToolDefinitions: IntegrationActionDefinition[];
	contextToolGuidance?: string[];
	actionToolGuidance?: string[];
	supportedComponents?: readonly RichCardComponentType[];
	/** Eager tools supported by this channel in the current conversation. */
	conversationTools?: readonly ConversationToolName[];
	/** Actions this channel gates behind human approval. Absent = none. */
	approval?: AgentApproval;
	/**
	 * The capabilities (context queries and actions) the agent may run on this
	 * channel. Absent = every capability. A list makes the run check each
	 * capability against its connection grant and refuse the rest.
	 */
	enabledCapabilities?: string[];
}

export interface IntegrationMessageContextStore {
	getLatest(threadId: string): Promise<IntegrationMessageContext | null>;
	setLatest(
		threadId: string,
		resourceId: string,
		context: IntegrationMessageContext,
	): Promise<void>;
	/**
	 * `recipientId` names the person or channel, so many threads of one recipient
	 * count once. `outboundText` is the message the task sent to this recipient.
	 */
	bindSession(
		derivedThreadId: string,
		origin: SessionBinding,
		options?: { recipientId?: string; outboundText?: string },
	): Promise<void>;
	resolveSession(derivedThreadId: string): Promise<SessionBinding | null>;
	resolveSessionReplyScope(derivedThreadId: string): Promise<SessionReplyScope | null>;
	/** Removes the task messages a turn carried, once it has accepted them. */
	consumeOutboundMessages(derivedThreadId: string, carried: string[]): Promise<void>;
	unbindSession(derivedThreadId: string): Promise<void>;
	/** Remembers which session sent a message, so a later delivery failure reaches that session. */
	recordSentMessage(
		derivedThreadId: string,
		messageId: string,
		origin: SessionBinding,
	): Promise<void>;
	resolveSentMessage(derivedThreadId: string, messageId: string): Promise<SessionBinding | null>;
}

export interface SessionBinding {
	threadId: string;
	resourceId: string;
}

/** What a reply on a task-bound thread may see of the task's session. */
export interface SessionReplyScope {
	binding: SessionBinding;
	/** True when the task also messaged other recipients. */
	sharedWithOtherRecipients: boolean;
	/** Messages the task sent to this recipient, oldest first. */
	outboundMessages: string[];
}

export interface IntegrationContextQueryParams {
	abortSignal?: AbortSignal;
	descriptor: IntegrationToolConnectionDescriptor;
	query: IntegrationContextQuery;
	input: Record<string, unknown>;
	persistence?: { threadId: string; resourceId: string };
}

export interface IntegrationContextQueryExecutor {
	execute(params: IntegrationContextQueryParams): Promise<unknown>;
}

export interface IntegrationActionParams {
	descriptor: IntegrationToolConnectionDescriptor;
	action: IntegrationAction;
	input: Record<string, unknown>;
	awaitResponse: boolean;
	runId?: string;
	toolCallId?: string;
	currentMessageContext?: IntegrationMessageContext;
	/** Memory scope of the run. It shows what started the run. */
	resourceId?: string;
	/** Read scope for `input.fileIds`. Undefined when the run has no thread. */
	fileScope?: { projectId: string; threadId: string };
}

export type IntegrationRecipientCheckParams = Pick<
	IntegrationActionParams,
	'descriptor' | 'action' | 'input' | 'resourceId' | 'currentMessageContext'
>;

export interface IntegrationActionExecutor {
	execute(params: IntegrationActionParams): Promise<IntegrationActionResult>;
	/** Returns the reason when the integration refuses the recipient, or undefined to allow it. */
	checkRecipient?(params: IntegrationRecipientCheckParams): string | undefined;
}

export type IntegrationActionResult =
	| {
			ok: true;
			messageContext?: IntegrationMessageContext;
			[key: string]: unknown;
	  }
	| {
			ok: false;
			error: {
				code: IntegrationErrorCode;
				message: string;
			};
	  };
