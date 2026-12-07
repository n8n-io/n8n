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
}

export interface AgentToolRunOptions {
	waitMs: number;
	maxRunMs: number;
	/** Called when `maxRunMs` aborts a run that is still going. */
	onHardStop?: (durationMs: number) => void;
}

type AgentToolStartedRun = { finished: Promise<void>; sessionId: string } & (
	| { status: 'success'; text: string }
	| { status: 'error'; message: string | null }
	| { status: 'running' }
);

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
}
