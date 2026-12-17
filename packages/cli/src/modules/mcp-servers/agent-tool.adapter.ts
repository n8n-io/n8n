import { Logger, ModuleRegistry } from '@n8n/backend-common';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import {
	AgentToolPort,
	type AgentToolCaller,
	type AgentToolDescription,
	type AgentToolInspection,
	type AgentToolListItem,
	type AgentToolRunInput,
	type AgentToolRunOptions,
	type AgentToolRunResult,
} from '@n8n/backend-module-mcp-servers';
import type { OperationContext, User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Agent } from '@/modules/agents/entities/agent.entity';
import type { AgentExecutionStreamChunk } from '@/modules/agents/types/agent-steering';
import { userHasScopes } from '@/permissions.ee/check-access';

const MCP_SERVER_AGENT_INTEGRATION_TYPE = 'mcp_server';

const APPROVAL_MESSAGE =
	'The agent waits for an approval or an input, and an AI client cannot give one. Ask a builder of the server to fix it.';

const STOPPED_MESSAGES: Partial<Record<string, string>> = {
	guardrail: 'The agent stopped at a limit that its builder set, for example its budget.',
	'max-iterations': 'The agent reached its step limit before it finished.',
	cancelled: 'The agent run was stopped before it finished.',
};

type RunServices = Awaited<ReturnType<typeof runServices>>;

type RunAnswer = { status: 'success'; text: string } | { status: 'error'; message: string | null };

async function runServices() {
	const [
		{ AgentExecutionOrchestratorService },
		{ AgentExecutionService },
		{ AgentChatExecutionService },
		{ hashAgentSandboxPrincipal },
		{ SESSION_STOPPED_REASON },
		{ N8nMemory },
	] = await Promise.all([
		import('@/modules/agents/agent-execution-orchestrator.service.js'),
		import('@/modules/agents/agent-execution.service.js'),
		import('@/modules/agents/agent-chat-execution.service.js'),
		import('@/modules/agents/agent-sandbox-principal.js'),
		import('@/modules/agents/agent-session-stop-reason.js'),
		import('@/modules/agents/integrations/n8n-memory.js'),
	]);
	return {
		orchestrator: Container.get(AgentExecutionOrchestratorService),
		executions: Container.get(AgentExecutionService),
		chatExecution: Container.get(AgentChatExecutionService),
		memory: Container.get(N8nMemory),
		hashAgentSandboxPrincipal,
		SESSION_STOPPED_REASON,
	};
}

async function agentServices() {
	const [{ AgentsService }, { runRequiresApproval }] = await Promise.all([
		import('@/modules/agents/agents.service.js'),
		import('@/modules/agents/agent-public-run.service.js'),
	]);
	return { agents: Container.get(AgentsService), runRequiresApproval };
}

function publishedConfig(agent: Pick<Agent, 'activeVersionId' | 'activeVersion'>) {
	return agent.activeVersionId ? (agent.activeVersion?.schema ?? null) : null;
}

function unavailableReason(
	agent: Pick<Agent, 'activeVersionId' | 'activeVersion' | 'schema' | 'integrations'>,
	runRequiresApproval: (config: Pick<Agent, 'schema' | 'integrations'>) => boolean,
) {
	const published = publishedConfig(agent);
	if (
		runRequiresApproval({ schema: published ?? agent.schema, integrations: agent.integrations })
	) {
		return 'needs_approval';
	}
	return published ? null : 'not_published';
}

@Service()
export class AgentToolAdapter extends AgentToolPort {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly logger: Logger,
	) {
		super();
	}

	async canAddAgents(user: User, projectId: string): Promise<boolean> {
		return await userHasScopes(user, ['agent:list', 'agent:execute'], false, { projectId });
	}

	async list(projectId: string, ctx?: OperationContext): Promise<AgentToolListItem[]> {
		if (!this.agentsEnabled()) return [];
		const { agents, runRequiresApproval } = await agentServices();
		const projectAgents = await agents.findByProjectId(projectId, ctx);
		return projectAgents
			.filter((agent) => !agent.isArchived)
			.map((agent) => ({
				agentId: agent.id,
				name: agent.name,
				description: (publishedConfig(agent) ?? agent.schema)?.description || null,
				personalisation: agent.schema?.personalisation ?? null,
				reason: unavailableReason(agent, runRequiresApproval),
			}));
	}

	async describe(
		projectId: string,
		agentId: string,
		options?: { allowDraft?: boolean; ctx?: OperationContext },
	): Promise<AgentToolDescription> {
		if (!this.agentsEnabled()) return { callable: false, reason: 'agents_disabled' };
		const { agents, runRequiresApproval } = await agentServices();
		const agent = await agents.findById(agentId, undefined, options?.ctx);
		if (!agent || agent.isArchived) return { callable: false, reason: 'not_found' };
		if (agent.projectId !== projectId) return { callable: false, reason: 'moved' };
		const published = publishedConfig(agent);
		if (!published && !options?.allowDraft) return { callable: false, reason: 'not_published' };
		const reason = unavailableReason(agent, runRequiresApproval);
		return {
			callable: true,
			...(reason ? { reason } : {}),
			name: agent.name,
			description: (published ?? agent.schema)?.description || null,
		};
	}

	async publishedVersionIds(
		projectId: string,
		agentIds: string[],
		ctx: OperationContext,
	): Promise<Map<string, string | null>> {
		if (!this.agentsEnabled()) return new Map(agentIds.map((id) => [id, null]));
		const { agents } = await agentServices();
		const projectAgents = await agents.findByProjectId(projectId, ctx);
		const versions = new Map(projectAgents.map((agent) => [agent.id, agent.activeVersionId]));
		return new Map(agentIds.map((id) => [id, versions.get(id) ?? null]));
	}

	async inspect(projectId: string, agentId: string, user: User): Promise<AgentToolInspection> {
		const hidden = { sourceName: null };
		if (!this.moduleRegistry.isActive('agents')) return hidden;
		if (!(await userHasScopes(user, ['agent:read'], false, { projectId }))) return hidden;
		const { agents } = await agentServices();
		const agent = await agents.findById(agentId, projectId);
		if (!agent || agent.isArchived) return hidden;
		return { sourceName: agent.name };
	}

	async run(
		projectId: string,
		agentId: string,
		{ message, sessionId }: AgentToolRunInput,
		caller: AgentToolCaller,
		{ waitMs, maxRunMs, onHardStop }: AgentToolRunOptions,
	): Promise<AgentToolRunResult> {
		const described = await this.describe(projectId, agentId);
		if (!described.callable) return { status: 'refused', reason: described.reason };

		const services = await runServices();
		const resourceId = `mcp-server:${caller.serverId}:user:${caller.userId}`;
		const continued =
			sessionId !== undefined &&
			(await this.ownsSession(services, { sessionId, projectId, agentId, resourceId }));
		const threadId = continued ? sessionId : `${agentId}:mcp-server:${randomUUID()}`;
		const controller = new AbortController();
		const startedAt = Date.now();
		const stream = services.orchestrator.executeForChatPublished({
			agentId,
			projectId,
			message,
			memory: { threadId, resourceId },
			sessionMode: continued ? 'existing' : 'new',
			integrationType: MCP_SERVER_AGENT_INTEGRATION_TYPE,
			allowBackgroundTasks: false,
			episodicScope: { disabled: true },
			sandboxPrincipalHash: services.hashAgentSandboxPrincipal({
				type: 'project-session',
				projectId,
				sessionId: resourceId,
			}),
			abortSignal: controller.signal,
		});

		const hardStop = setTimeout(() => {
			controller.abort(services.SESSION_STOPPED_REASON);
			// Telemetry only. A throw in a timer is an uncaught exception on main.
			try {
				onHardStop?.(Math.max(0, Date.now() - startedAt));
			} catch (error) {
				this.logger.warn('Could not record the hard stop of an agent tool run', {
					error: ensureError(error).message,
				});
			}
		}, maxRunMs);
		const outcome = this.readAnswer(stream, async () => {
			const execution = await services.executions.findLatestSuspendedRun(threadId);
			if (execution) {
				await services.chatExecution.cancelSessionSuspension(agentId, threadId, execution.id);
			}
		}).finally(() => clearTimeout(hardStop));
		const finished = outcome.then(() => undefined);
		const waitEnd = new AbortController();
		const settled = await Promise.race([
			outcome,
			sleep(waitMs, 'running' as const, { signal: waitEnd.signal }),
		]);
		waitEnd.abort();
		return settled === 'running'
			? { status: 'running', sessionId: threadId, finished }
			: { ...settled, sessionId: threadId, finished };
	}

	private async ownsSession(
		services: RunServices,
		session: { sessionId: string; projectId: string; agentId: string; resourceId: string },
	): Promise<boolean> {
		const [thread, memoryThread] = await Promise.all([
			services.executions.findThreadById(session.sessionId),
			services.memory.getImplementation(session.agentId).getThread(session.sessionId),
		]);
		return (
			thread?.projectId === session.projectId &&
			thread.agentId === session.agentId &&
			memoryThread?.resourceId === session.resourceId
		);
	}

	private async readAnswer(
		stream: AsyncGenerator<AgentExecutionStreamChunk>,
		cancelSuspension: () => Promise<void>,
	): Promise<RunAnswer> {
		let text = '';
		let suspended = false;
		let stoppedMessage: string | undefined;
		let failure: unknown;
		try {
			for await (const chunk of stream) {
				if (chunk.type === 'error') failure ??= chunk.error;
				else if (chunk.type === 'tool-call') text = '';
				else if (chunk.type === 'text-delta') text += chunk.delta;
				else if (chunk.type === 'tool-call-suspended') suspended = true;
				else if (chunk.type === 'finish' && chunk.finishReason === 'error')
					failure ??= new Error('The agent run finished with an error.');
				else if (chunk.type === 'finish') stoppedMessage = STOPPED_MESSAGES[chunk.finishReason];
			}
		} catch (error) {
			failure ??= error;
		}
		if (suspended) {
			await cancelSuspension().catch((error: unknown) =>
				this.logger.error('Could not cancel a parked agent run of a custom MCP server.', { error }),
			);
			return { status: 'error', message: APPROVAL_MESSAGE };
		}
		if (failure === undefined) {
			return stoppedMessage
				? { status: 'error', message: stoppedMessage }
				: { status: 'success', text };
		}
		if (failure instanceof UserError) return { status: 'error', message: failure.message };
		this.logger.error('An agent tool of a custom MCP server failed.', { error: failure });
		return { status: 'error', message: null };
	}

	private agentsEnabled() {
		return (
			this.moduleRegistry.isActive('agents') &&
			this.moduleRegistry.settings.get('agents')?.enabled !== false
		);
	}
}
