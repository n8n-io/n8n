import type { McpServerAgentUnavailableReason } from '@n8n/api-types';
import type { User } from '@n8n/db';

export type AgentToolRefusal =
	| McpServerAgentUnavailableReason
	| 'not_found'
	| 'moved'
	| 'agents_disabled';

export type AgentToolCheck = { callable: true } | { callable: false; reason: AgentToolRefusal };

export interface AgentToolListItem {
	agentId: string;
	name: string;
	description: string | null;
	reason: McpServerAgentUnavailableReason | null;
}

export type AgentToolDescription =
	| { callable: true; name: string; description: string | null }
	| { callable: false; reason: AgentToolRefusal };

export interface AgentToolInspection {
	sourceName: string | null;
	instructions: string | null;
}

export interface AgentToolCaller {
	serverId: string;
	userId: string;
}

export interface AgentToolRunOptions {
	waitMs: number;
	maxRunMs: number;
}

export type AgentToolStartedRun = { finished: Promise<void> } & (
	| { status: 'success'; text: string }
	| { status: 'error'; message: string | null }
	| { status: 'running' }
);

export type AgentToolRunResult =
	| { status: 'refused'; reason: AgentToolRefusal }
	| AgentToolStartedRun;

export abstract class AgentToolPort {
	abstract list(projectId: string): Promise<AgentToolListItem[]>;

	abstract check(projectId: string, agentId: string): Promise<AgentToolCheck>;

	abstract describe(projectId: string, agentId: string): Promise<AgentToolDescription>;

	abstract inspect(projectId: string, agentId: string, user: User): Promise<AgentToolInspection>;

	abstract run(
		projectId: string,
		agentId: string,
		message: string,
		caller: AgentToolCaller,
		options: AgentToolRunOptions,
	): Promise<AgentToolRunResult>;
}
