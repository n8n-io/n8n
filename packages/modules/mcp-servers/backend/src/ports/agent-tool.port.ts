import type { McpServerAgentToolCandidate, McpServerAgentUnavailableReason } from '@n8n/api-types';
import type { User } from '@n8n/db';

export type AgentToolRefusal = 'not_published' | 'not_found' | 'moved' | 'agents_disabled';

export interface AgentToolListItem {
	agentId: string;
	name: string;
	description: string | null;
	personalisation: McpServerAgentToolCandidate['personalisation'];
	reason: McpServerAgentUnavailableReason | null;
}

export type AgentToolDescription =
	| {
			callable: true;
			reason?: McpServerAgentUnavailableReason;
			name: string;
			description: string | null;
	  }
	| { callable: false; reason: AgentToolRefusal };

export interface AgentToolInspection {
	sourceName: string | null;
}

export interface AgentToolCaller {
	serverId: string;
	userId: string;
}

export interface AgentToolRunInput {
	message: string;
	sessionId?: string;
	title?: string;
}

export interface AgentToolRunOptions {
	waitMs: number;
	maxRunMs: number;
	keepSuspended?: boolean;
}

export type AgentTurnTimelineEvent =
	| { type: 'text'; content: string }
	| {
			type: 'tool-call';
			toolCallId: string;
			name: string;
			displayName: string | null;
			startTime: number;
			endTime: number;
			success: boolean;
	  }
	| { type: 'suspension'; toolCallId: string; toolName: string }
	| { type: 'hitl-response'; toolCallId: string; response: unknown }
	| { type: 'input' };

export interface AgentTurnExecution {
	id: string;
	status: 'running' | 'success' | 'error' | 'cancelled' | 'interrupted' | 'awaiting';
	hitlStatus: 'suspended' | 'resumed' | null;
	finishReason: string | null;
	createdAt: number;
	updatedAt: number;
	stoppedAt: number | null;
	timeline: AgentTurnTimelineEvent[];
}

export interface AgentPendingApproval {
	toolCallId: string;
	toolName: string;
	displayName: string | null;
	description: string | null;
	args: unknown;
}

export interface AgentTurnSnapshot {
	agentId: string;
	agentName: string;
	projectId: string;
	sessionTitle: string;
	executions: AgentTurnExecution[];
	pendingApprovals: AgentPendingApproval[];
	waitsForOtherInput: boolean;
	queuedMessages: number;
}

export interface AgentSessionStatus {
	agentId: string;
	agentName: string;
	projectId: string;
	title: string;
	state: 'running' | 'awaiting_approval' | 'idle';
	pendingApprovals: string[];
}

export type AgentSessionListStatus =
	| 'running'
	| 'awaiting_approval'
	| 'success'
	| 'error'
	| 'cancelled';

export interface AgentSessionListItem {
	sessionId: string;
	agentId: string;
	agentName: string;
	title: string;
	status: AgentSessionListStatus;
	lastActivityAt: string;
}

export interface AgentSessionList {
	sessions: AgentSessionListItem[];
	nextCursor: string | null;
}

export type AgentSessionTranscript =
	| {
			status: 'ok';
			agentId: string;
			agentName: string;
			title: string;
			transcript: string;
			nextCursor: string | null;
	  }
	| { status: 'invalid_cursor' };

export interface AgentSessionSearchHit {
	sessionId: string;
	agentId: string;
	agentName: string;
	title: string;
	snippet: string;
	at: string;
}

export interface AgentApprovalDecision {
	approved: boolean;
	reason?: string;
}

export type AgentApprovalAnswer =
	| { status: 'resumed'; finished: Promise<AgentToolAnswer> }
	| { status: 'not_found' };

export type AgentToolAnswer =
	| { status: 'success'; text: string }
	| { status: 'error'; message: string | null };

type AgentToolStartedRun = {
	finished: Promise<void>;
	answer: Promise<AgentToolAnswer>;
	sessionId: string;
} & (AgentToolAnswer | { status: 'running' });

export type AgentToolRunResult =
	| { status: 'refused'; reason: AgentToolRefusal }
	| AgentToolStartedRun;

export abstract class AgentToolPort {
	abstract canAddAgents(user: User, projectId: string): Promise<boolean>;

	abstract list(projectId: string): Promise<AgentToolListItem[]>;

	abstract describe(
		projectId: string,
		agentId: string,
		options?: { allowDraft?: boolean },
	): Promise<AgentToolDescription>;

	abstract inspect(projectId: string, agentId: string, user: User): Promise<AgentToolInspection>;

	abstract run(
		projectId: string,
		agentId: string,
		input: AgentToolRunInput,
		caller: AgentToolCaller,
		options: AgentToolRunOptions,
	): Promise<AgentToolRunResult>;

	abstract readTurn(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		since: number,
	): Promise<AgentTurnSnapshot | null>;

	abstract answerApproval(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		toolCallId: string,
		decision: AgentApprovalDecision,
		options: { maxRunMs: number },
	): Promise<AgentApprovalAnswer>;

	abstract sessionStatus(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
	): Promise<AgentSessionStatus | null>;

	abstract sendToRunningSession(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		message: string,
	): Promise<boolean>;

	abstract stopSession(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
	): Promise<boolean>;

	abstract listSessions(
		projectId: string,
		caller: AgentToolCaller,
		options: { agentIds?: string[]; status?: AgentSessionListStatus; cursor?: string },
	): Promise<AgentSessionList>;

	abstract readSession(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		options: { cursor?: string; maxToolValueLength?: number },
	): Promise<AgentSessionTranscript | null>;

	abstract searchSessions(
		projectId: string,
		caller: AgentToolCaller,
		query: string,
		options: { agentIds?: string[] },
	): Promise<AgentSessionSearchHit[]>;
}
