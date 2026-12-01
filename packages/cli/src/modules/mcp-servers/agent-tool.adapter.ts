import { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	AgentToolPort,
	type AgentToolCaller,
	type AgentToolCheck,
	type AgentToolDescription,
	type AgentToolInspection,
	type AgentToolListItem,
	type AgentToolRunOptions,
	type AgentToolRunResult,
} from '@n8n/backend-module-mcp-servers';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Agent } from '@/modules/agents/entities/agent.entity';
import type { AgentExecutionStreamChunk } from '@/modules/agents/types/agent-steering';
import { userHasScopes } from '@/permissions.ee/check-access';

const MCP_SERVER_AGENT_INTEGRATION_TYPE = 'mcp_server';

const APPROVAL_MESSAGE =
	'The agent waits for an approval, and an AI client cannot give one. Ask a builder of the server to fix it.';

type RunAnswer = { status: 'success'; text: string } | { status: 'error'; message: string | null };

async function runServices() {
	const [
		{ AgentExecutionOrchestratorService },
		{ hashAgentSandboxPrincipal },
		{ SESSION_STOPPED_REASON },
	] = await Promise.all([
		import('@/modules/agents/agent-execution-orchestrator.service.js'),
		import('@/modules/agents/agent-sandbox-principal.js'),
		import('@/modules/agents/agent-session-stop-reason.js'),
	]);
	return {
		orchestrator: Container.get(AgentExecutionOrchestratorService),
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

@Service()
export class AgentToolAdapter extends AgentToolPort {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly logger: Logger,
	) {
		super();
	}

	async list(projectId: string): Promise<AgentToolListItem[]> {
		if (!this.agentsActive()) return [];
		const { agents, runRequiresApproval } = await agentServices();
		const projectAgents = await agents.findByProjectId(projectId);
		return projectAgents
			.filter((agent) => !agent.isArchived)
			.map((agent) => {
				const published = publishedConfig(agent);
				return {
					agentId: agent.id,
					name: agent.name,
					description: (published ?? agent.schema)?.description || null,
					reason: !published
						? 'not_published'
						: runRequiresApproval({ schema: published, integrations: agent.integrations })
							? 'needs_approval'
							: null,
				};
			});
	}

	async check(projectId: string, agentId: string): Promise<AgentToolCheck> {
		const described = await this.describe(projectId, agentId);
		return described.callable ? { callable: true } : described;
	}

	async describe(projectId: string, agentId: string): Promise<AgentToolDescription> {
		if (!this.agentsActive()) return { callable: false, reason: 'agents_disabled' };
		const { agents, runRequiresApproval } = await agentServices();
		const agent = await agents.findById(agentId);
		if (!agent || agent.isArchived) return { callable: false, reason: 'not_found' };
		if (agent.projectId !== projectId) return { callable: false, reason: 'moved' };
		const published = publishedConfig(agent);
		if (!published) return { callable: false, reason: 'not_published' };
		if (runRequiresApproval({ schema: published, integrations: agent.integrations })) {
			return { callable: false, reason: 'needs_approval' };
		}
		return { callable: true, name: agent.name, description: published.description || null };
	}

	async inspect(projectId: string, agentId: string, user: User): Promise<AgentToolInspection> {
		if (!this.agentsActive()) return { sourceName: null, instructions: null };
		const { agents } = await agentServices();
		const agent = await agents.findById(agentId, projectId);
		if (!agent || agent.isArchived) return { sourceName: null, instructions: null };
		const canRead = await userHasScopes(user, ['agent:read'], false, { projectId });
		return {
			sourceName: agent.name,
			instructions: canRead ? (publishedConfig(agent)?.instructions ?? null) : null,
		};
	}

	async run(
		projectId: string,
		agentId: string,
		message: string,
		caller: AgentToolCaller,
		{ waitMs, maxRunMs }: AgentToolRunOptions,
	): Promise<AgentToolRunResult> {
		const described = await this.describe(projectId, agentId);
		if (!described.callable) return { status: 'refused', reason: described.reason };

		const { orchestrator, hashAgentSandboxPrincipal, SESSION_STOPPED_REASON } = await runServices();
		const resourceId = `mcp-server:${caller.serverId}:user:${caller.userId}`;
		const threadId = `${agentId}:${resourceId}:${randomUUID()}`;
		const controller = new AbortController();
		const stream = orchestrator.executeForChatPublished({
			agentId,
			projectId,
			message,
			memory: { threadId, resourceId },
			integrationType: MCP_SERVER_AGENT_INTEGRATION_TYPE,
			allowBackgroundTasks: false,
			episodicScope: { disabled: true },
			sandboxPrincipalHash: hashAgentSandboxPrincipal({
				type: 'project-session',
				projectId,
				sessionId: threadId,
			}),
			abortSignal: controller.signal,
		});

		const hardStop = setTimeout(() => controller.abort(SESSION_STOPPED_REASON), maxRunMs);
		const outcome = this.readAnswer(stream).finally(() => clearTimeout(hardStop));
		const finished = outcome.then(() => undefined);
		const waitEnd = new AbortController();
		const settled = await Promise.race([
			outcome,
			sleep(waitMs, 'running' as const, { signal: waitEnd.signal }),
		]);
		waitEnd.abort();
		return settled === 'running' ? { status: 'running', finished } : { ...settled, finished };
	}

	private async readAnswer(stream: AsyncGenerator<AgentExecutionStreamChunk>): Promise<RunAnswer> {
		let text = '';
		let suspended = false;
		let failure: unknown;
		try {
			for await (const chunk of stream) {
				if (chunk.type === 'error') failure ??= chunk.error;
				else if (chunk.type === 'text-delta') text += chunk.delta;
				else if (chunk.type === 'tool-call-suspended') suspended = true;
			}
		} catch (error) {
			failure ??= error;
		}
		if (suspended) return { status: 'error', message: APPROVAL_MESSAGE };
		if (failure === undefined) return { status: 'success', text };
		if (failure instanceof UserError) return { status: 'error', message: failure.message };
		this.logger.error('An agent tool of a custom MCP server failed.', { error: failure });
		return { status: 'error', message: null };
	}

	private agentsActive() {
		return this.moduleRegistry.isActive('agents');
	}
}
