import type { McpServerAgentToolCandidate, McpServerAgentUnavailableReason } from '@n8n/api-types';
import type { McpAgentRun } from '@n8n/backend-services/observability';
import type { OperationContext, User } from '@n8n/db';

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
	/**
	 * Call the draft of the agent as the person of the caller, as the test chat of the agent does.
	 * The preview URL of a server uses it. Without it, n8n calls the published agent.
	 */
	draft?: boolean;
	/** Also return the trace of the agent, for the internal trace of the call. */
	collectTrace?: boolean;
}

type AgentToolStartedRun = {
	finished: Promise<void>;
	sessionId: string;
	/** Only with `collectTrace`, and only when agent tracing is on. */
	spanContext?: McpAgentRun['spanContext'];
} & (
	| { status: 'success'; text: string }
	| { status: 'error'; message: string | null }
	| { status: 'running' }
);

export type AgentToolRunResult =
	| { status: 'refused'; reason: AgentToolRefusal }
	| AgentToolStartedRun;

export abstract class AgentToolPort {
	abstract canAddAgents(user: User, projectId: string): Promise<boolean>;

	/** Whether `user` can archive or delete the agent. Both need the delete permission. */
	abstract canDelete(user: User, agentId: string): Promise<boolean>;

	abstract list(projectId: string, ctx?: OperationContext): Promise<AgentToolListItem[]>;

	abstract describe(
		projectId: string,
		agentId: string,
		options?: { allowDraft?: boolean; ctx?: OperationContext },
	): Promise<AgentToolDescription>;

	abstract inspect(projectId: string, agentId: string, user: User): Promise<AgentToolInspection>;

	/**
	 * The id of the published version of each agent, for the record of a server publish. An agent
	 * that the project does not own, or that is not published, maps to `null`.
	 */
	abstract publishedVersionIds(
		projectId: string,
		agentIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, string | null>>;

	abstract run(
		projectId: string,
		agentId: string,
		input: AgentToolRunInput,
		caller: AgentToolCaller,
		options: AgentToolRunOptions,
	): Promise<AgentToolRunResult>;
}
