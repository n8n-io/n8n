import { Logger, ModuleRegistry } from '@n8n/backend-common';
import {
	AgentToolPort,
	type AgentApprovalAnswer,
	type AgentApprovalDecision,
	type AgentPendingApproval,
	type AgentSessionList,
	type AgentSessionListItem,
	type AgentSessionListStatus,
	type AgentSessionSearchHit,
	type AgentSessionStatus,
	type AgentSessionTranscript,
	type AgentToolAnswer,
	type AgentTurnExecution,
	type AgentTurnSnapshot,
	type AgentTurnTimelineEvent,
	type AgentToolCaller,
	type AgentToolDescription,
	type AgentToolInspection,
	type AgentToolListItem,
	type AgentToolRunInput,
	type AgentToolRunOptions,
	type AgentToolRunResult,
} from '@n8n/backend-module-mcp-servers';
import type { User } from '@n8n/db';
import { Container, Service } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import { randomString } from 'n8n-workflow';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Agent } from '@/modules/agents/entities/agent.entity';
import type { AgentExecution } from '@/modules/agents/entities/agent-execution.entity';
import type { TimelineEvent } from '@/modules/agents/execution-recorder';
import type { AgentExecutionStreamChunk } from '@/modules/agents/types/agent-steering';
import { userHasScopes } from '@/permissions.ee/check-access';

const MCP_SERVER_AGENT_INTEGRATION_TYPE = 'mcp_server';
const SESSION_LIVENESS_GRACE_MS = 90_000;
const SESSION_LIST_PAGE_SIZE = 20;
const SESSION_ID_LENGTH = 10;
const MESSAGE_TITLE_MAX_LENGTH = 60;
const SEARCH_RESULT_LIMIT = 20;
const SNIPPET_RADIUS = 120;

const APPROVAL_MESSAGE =
	'The agent waits for an approval or an input, and an AI client cannot give one. Ask a builder of the server to fix it.';

const STOPPED_MESSAGES: Partial<Record<string, string>> = {
	guardrail: 'The agent stopped at a limit that its builder set, for example its budget.',
	'max-iterations': 'The agent reached its step limit before it finished.',
	cancelled: 'The agent run was stopped before it finished.',
};

type RunServices = Awaited<ReturnType<typeof runServices>>;
type SessionServices = Awaited<ReturnType<typeof sessionServices>>;

type RunAnswer = AgentToolAnswer;

function resourceIdOf(caller: AgentToolCaller) {
	return `mcp-server:${caller.serverId}:user:${caller.userId}`;
}

function messageText(content: unknown): string {
	if (!isRecord(content) || !Array.isArray(content.content)) return '';
	return content.content
		.flatMap((part: unknown) =>
			isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
		)
		.join(' ');
}

function snippetAround(text: string, query: string): string {
	const flat = text.replace(/\s+/g, ' ').trim();
	const at = flat.toLowerCase().indexOf(query.toLowerCase());
	const start = Math.max(0, at - SNIPPET_RADIUS);
	const end = Math.min(flat.length, Math.max(at, 0) + query.length + SNIPPET_RADIUS);
	return `${start > 0 ? '...' : ''}${flat.slice(start, end)}${end < flat.length ? '...' : ''}`;
}

function titleFromMessage(message: string): string {
	const text = message.replace(/\s+/g, ' ').trim();
	if (text.length <= MESSAGE_TITLE_MAX_LENGTH) return text;
	const cut = text.slice(0, MESSAGE_TITLE_MAX_LENGTH);
	const lastSpace = cut.lastIndexOf(' ');
	return `${(lastSpace > MESSAGE_TITLE_MAX_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trim()}...`;
}

function withoutBuilderText(transcript: string): string {
	return transcript
		.replace(/^<preview_session_context>\nPreview session transcript/, 'Session transcript')
		.replace(
			'\n\nThe user shared this transcript of a real conversation with the target agent\nso you can assess its behavior and improve its configuration.',
			'',
		)
		.replace(/\n<\/preview_session_context>$/, '');
}

function toTurnEvent(event: TimelineEvent): AgentTurnTimelineEvent[] {
	switch (event.type) {
		case 'text':
			return [{ type: 'text', content: event.content }];
		case 'tool-call':
			return [
				{
					type: 'tool-call',
					toolCallId: event.toolCallId,
					name: event.name,
					displayName: event.workflowName ?? event.nodeDisplayName ?? null,
					startTime: event.startTime,
					endTime: event.endTime,
					success: event.success,
				},
			];
		case 'suspension':
			return [{ type: 'suspension', toolCallId: event.toolCallId, toolName: event.toolName }];
		case 'hitl-response':
			return [{ type: 'hitl-response', toolCallId: event.toolCallId, response: event.response }];
		case 'input':
			return [{ type: 'input' }];
		default:
			return [];
	}
}

function toTurnExecution(
	execution: AgentExecution,
	timeline: TimelineEvent[] | null,
): AgentTurnExecution {
	return {
		id: execution.id,
		status: execution.status,
		hitlStatus: execution.hitlStatus,
		finishReason: execution.finishReason,
		createdAt: execution.createdAt.getTime(),
		updatedAt: execution.updatedAt.getTime(),
		stoppedAt: execution.stoppedAt?.getTime() ?? null,
		timeline: (timeline ?? []).flatMap(toTurnEvent),
	};
}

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

async function sessionServices() {
	const [
		run,
		{ N8NCheckpointStorage },
		{ AgentExecutionRepository },
		{ AgentSessionStopService },
		{ parseStandardApprovalSuspension },
		{ toSessionTitle },
	] = await Promise.all([
		runServices(),
		import('@/modules/agents/integrations/n8n-checkpoint-storage.js'),
		import('@/modules/agents/repositories/agent-execution.repository.js'),
		import('@/modules/agents/agent-session-stop.service.js'),
		import('@/modules/agents/standard-approval.js'),
		import('@/modules/agents/agent-session-read.js'),
	]);
	return {
		...run,
		checkpoints: Container.get(N8NCheckpointStorage),
		executionRows: Container.get(AgentExecutionRepository),
		sessionStop: Container.get(AgentSessionStopService),
		parseStandardApprovalSuspension,
		toSessionTitle,
	};
}

async function steeringServices() {
	const [session, { AgentMessageQueueService }, { AgentMessageQueueRepository }] =
		await Promise.all([
			sessionServices(),
			import('@/modules/agents/agent-message-queue.service.js'),
			import('@/modules/agents/repositories/agent-message-queue.repository.js'),
		]);
	return {
		...session,
		queue: Container.get(AgentMessageQueueService),
		queueItems: Container.get(AgentMessageQueueRepository),
	};
}

async function transcriptServices() {
	const [
		session,
		{ AgentMessageRepository },
		{ formatAgentSessionTranscriptPage },
		{ toAgentSessionDetail },
	] = await Promise.all([
		sessionServices(),
		import('@/modules/agents/repositories/agent-message.repository.js'),
		import('@/modules/agents/format-agent-session-context.js'),
		import('@/modules/agents/agent-session-read.js'),
	]);
	return {
		...session,
		messages: Container.get(AgentMessageRepository),
		formatAgentSessionTranscriptPage,
		toAgentSessionDetail,
	};
}

async function agentServices() {
	const { AgentsService } = await import('@/modules/agents/agents.service.js');
	return { agents: Container.get(AgentsService) };
}

function publishedConfig(agent: Pick<Agent, 'activeVersionId' | 'activeVersion'>) {
	return agent.activeVersionId ? (agent.activeVersion?.schema ?? null) : null;
}

function unavailableReason(agent: Pick<Agent, 'activeVersionId' | 'activeVersion'>) {
	return publishedConfig(agent) ? null : 'not_published';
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

	async list(projectId: string): Promise<AgentToolListItem[]> {
		if (!this.agentsEnabled()) return [];
		const { agents } = await agentServices();
		const projectAgents = await agents.findByProjectId(projectId);
		return projectAgents
			.filter((agent) => !agent.isArchived)
			.map((agent) => ({
				agentId: agent.id,
				name: agent.name,
				description: (publishedConfig(agent) ?? agent.schema)?.description || null,
				personalisation: agent.schema?.personalisation ?? null,
				reason: unavailableReason(agent),
			}));
	}

	async describe(
		projectId: string,
		agentId: string,
		options?: { allowDraft?: boolean },
	): Promise<AgentToolDescription> {
		if (!this.agentsEnabled()) return { callable: false, reason: 'agents_disabled' };
		const { agents } = await agentServices();
		const agent = await agents.findById(agentId);
		if (!agent || agent.isArchived) return { callable: false, reason: 'not_found' };
		if (agent.projectId !== projectId) return { callable: false, reason: 'moved' };
		const published = publishedConfig(agent);
		if (!published && !options?.allowDraft) return { callable: false, reason: 'not_published' };
		const reason = unavailableReason(agent);
		return {
			callable: true,
			...(reason ? { reason } : {}),
			name: agent.name,
			description: (published ?? agent.schema)?.description || null,
		};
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
		{ message, sessionId, title }: AgentToolRunInput,
		caller: AgentToolCaller,
		{ waitMs, maxRunMs, keepSuspended = false }: AgentToolRunOptions,
	): Promise<AgentToolRunResult> {
		const described = await this.describe(projectId, agentId);
		if (!described.callable) return { status: 'refused', reason: described.reason };

		const services = await runServices();
		const resourceId = resourceIdOf(caller);
		const continued =
			sessionId !== undefined &&
			(await this.ownsSession(services, { sessionId, projectId, agentId, resourceId }));
		const threadId = continued ? sessionId : randomString(SESSION_ID_LENGTH);
		const controller = new AbortController();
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

		const hardStop = setTimeout(() => controller.abort(services.SESSION_STOPPED_REASON), maxRunMs);
		const outcome = this.readAnswer(
			stream,
			async () => {
				const execution = await services.executions.findLatestSuspendedRun(threadId);
				if (execution) {
					await services.chatExecution.cancelSessionSuspension(agentId, threadId, execution.id);
				}
			},
			keepSuspended,
		).finally(() => clearTimeout(hardStop));
		const finished = outcome.then(() => undefined);
		const waitEnd = new AbortController();
		const settled = await Promise.race([
			outcome,
			sleep(waitMs, 'running' as const, { signal: waitEnd.signal }),
		]);
		waitEnd.abort();
		if (!continued) {
			const session = { projectId, agentId, threadId };
			const sessionTitle = title ?? titleFromMessage(message);
			await services.executions.applyGeneratedTitle(session, sessionTitle, null);
			void finished.then(
				async () => await services.executions.applyGeneratedTitle(session, sessionTitle, null),
			);
		}
		return settled === 'running'
			? { status: 'running', sessionId: threadId, finished, answer: outcome }
			: { ...settled, sessionId: threadId, finished, answer: outcome };
	}

	async readTurn(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		since: number,
	): Promise<AgentTurnSnapshot | null> {
		const services = await steeringServices();
		const thread = await this.findOwnedThread(services, projectId, caller, sessionId);
		if (!thread) return null;
		const rows = (await services.executionRows.findByThreadIdOrdered(sessionId)).filter(
			(row) => row.createdAt.getTime() >= since - 1_000,
		);
		const executions = await Promise.all(
			rows.map(async (row) =>
				toTurnExecution(
					row,
					row.storedAt === 'db' && row.timeline
						? row.timeline
						: await services.executions.findExecutionTimeline(thread.agentId, sessionId, row.id),
				),
			),
		);
		const checkpoint = await services.checkpoints.findSuspendedForThread(thread.agentId, sessionId);
		const pendingApprovals: AgentPendingApproval[] = [];
		let waitsForOtherInput = false;
		for (const [toolCallId, pending] of Object.entries(checkpoint?.pendingToolCalls ?? {})) {
			if (!pending.suspended) continue;
			const approval = services.parseStandardApprovalSuspension(pending);
			if (!approval) {
				waitsForOtherInput = true;
				continue;
			}
			pendingApprovals.push({
				toolCallId,
				toolName: approval.toolName,
				displayName: approval.displayName ?? null,
				description: approval.description ?? null,
				args: approval.args,
			});
		}
		return {
			agentId: thread.agentId,
			agentName: thread.agentName,
			projectId: thread.projectId,
			sessionTitle: services.toSessionTitle(thread.title, thread.sessionNumber),
			executions,
			pendingApprovals,
			waitsForOtherInput,
			queuedMessages: (await services.queueItems.hasItems(sessionId)) ? 1 : 0,
		};
	}

	async answerApproval(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		toolCallId: string,
		decision: AgentApprovalDecision,
		{ maxRunMs }: { maxRunMs: number },
	): Promise<AgentApprovalAnswer> {
		const services = await sessionServices();
		const thread = await this.findOwnedThread(services, projectId, caller, sessionId);
		if (!thread) return { status: 'not_found' };
		const runId = await services.checkpoints.findApprovalRunId(
			thread.agentId,
			sessionId,
			toolCallId,
		);
		if (!runId) return { status: 'not_found' };
		const controller = new AbortController();
		const stream = services.orchestrator.resumeForChat({
			agentId: thread.agentId,
			projectId,
			runId,
			toolCallId,
			resumeData: decision,
			integrationType: MCP_SERVER_AGENT_INTEGRATION_TYPE,
			expectedMemory: { threadId: sessionId, resourceId: resourceIdOf(caller) },
			allowBackgroundTasks: false,
			abortSignal: controller.signal,
		});
		const hardStop = setTimeout(() => controller.abort(services.SESSION_STOPPED_REASON), maxRunMs);
		const finished = this.readAnswer(stream, async () => {}, true).finally(() =>
			clearTimeout(hardStop),
		);
		return { status: 'resumed', finished };
	}

	async sessionStatus(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
	): Promise<AgentSessionStatus | null> {
		if (!this.agentsEnabled()) return null;
		const services = await sessionServices();
		const thread = await this.findOwnedThread(services, projectId, caller, sessionId);
		if (!thread) return null;
		const [latest, checkpoint] = await Promise.all([
			services.executionRows.findLatestByThreadId(sessionId),
			services.checkpoints.findSuspendedForThread(thread.agentId, sessionId),
		]);
		const pendingApprovals = Object.values(checkpoint?.pendingToolCalls ?? {})
			.filter((pending) => pending.suspended)
			.map((pending) => pending.toolName);
		const running =
			latest?.status === 'running' &&
			Date.now() - latest.updatedAt.getTime() <= SESSION_LIVENESS_GRACE_MS;
		return {
			agentId: thread.agentId,
			agentName: thread.agentName,
			projectId: thread.projectId,
			title: services.toSessionTitle(thread.title, thread.sessionNumber),
			state: pendingApprovals.length > 0 ? 'awaiting_approval' : running ? 'running' : 'idle',
			pendingApprovals,
		};
	}

	async listSessions(
		projectId: string,
		caller: AgentToolCaller,
		{
			agentIds,
			status,
			cursor,
		}: { agentIds?: string[]; status?: AgentSessionListStatus; cursor?: string },
	): Promise<AgentSessionList> {
		const services = await transcriptServices();
		const offset = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
		const activity = await services.messages.findThreadActivityByResourceId(resourceIdOf(caller), {
			agentIds,
			offset,
			limit: SESSION_LIST_PAGE_SIZE,
		});
		const sessions = await Promise.all(
			activity.map(async ({ threadId, lastMessageAt }) => {
				const thread = await services.executions.findThreadById(threadId);
				if (thread?.projectId !== projectId) return null;
				return {
					sessionId: threadId,
					agentId: thread.agentId,
					agentName: thread.agentName,
					title: services.toSessionTitle(thread.title, thread.sessionNumber),
					status: await this.listStatus(services, thread.agentId, threadId),
					lastActivityAt: lastMessageAt.toISOString(),
				};
			}),
		);
		return {
			sessions: sessions.filter(
				(session): session is AgentSessionListItem =>
					session !== null && (!status || session.status === status),
			),
			nextCursor:
				activity.length === SESSION_LIST_PAGE_SIZE ? String(offset + SESSION_LIST_PAGE_SIZE) : null,
		};
	}

	async readSession(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		{ cursor, maxToolValueLength }: { cursor?: string; maxToolValueLength?: number },
	): Promise<AgentSessionTranscript | null> {
		const services = await transcriptServices();
		const thread = await this.findOwnedThread(services, projectId, caller, sessionId);
		if (!thread) return null;
		const detail = await services.executions.getThreadDetail(
			sessionId,
			projectId,
			thread.agentId,
			caller.userId,
		);
		if (!detail) return null;
		const { thread: sessionThread, executions } = services.toAgentSessionDetail(detail);
		const title = services.toSessionTitle(sessionThread.title, sessionThread.sessionNumber);
		const page = services.formatAgentSessionTranscriptPage(
			{ ...sessionThread, title },
			executions,
			{ cursor, maxToolValueLength },
		);
		if (!page.ok) return { status: 'invalid_cursor' };
		return {
			status: 'ok',
			agentId: thread.agentId,
			agentName: thread.agentName,
			title,
			transcript: withoutBuilderText(page.transcript),
			nextCursor: page.nextCursor,
		};
	}

	async searchSessions(
		projectId: string,
		caller: AgentToolCaller,
		query: string,
		{ agentIds }: { agentIds?: string[] },
	): Promise<AgentSessionSearchHit[]> {
		const services = await transcriptServices();
		const rows = await services.messages.searchByResourceId(resourceIdOf(caller), query, {
			agentIds,
			limit: SEARCH_RESULT_LIMIT * 5,
		});
		const hits = new Map<string, AgentSessionSearchHit>();
		for (const row of rows) {
			if (hits.size >= SEARCH_RESULT_LIMIT) break;
			if (hits.has(row.threadId)) continue;
			const text = messageText(row.content);
			if (!text.toLowerCase().includes(query.toLowerCase())) continue;
			const thread = await services.executions.findThreadById(row.threadId);
			if (thread?.projectId !== projectId) continue;
			hits.set(row.threadId, {
				sessionId: row.threadId,
				agentId: thread.agentId,
				agentName: thread.agentName,
				title: services.toSessionTitle(thread.title, thread.sessionNumber),
				snippet: snippetAround(text, query),
				at: row.createdAt.toISOString(),
			});
		}
		return [...hits.values()];
	}

	private async listStatus(
		services: SessionServices,
		agentId: string,
		threadId: string,
	): Promise<AgentSessionListStatus> {
		const [latest, checkpoint] = await Promise.all([
			services.executionRows.findLatestByThreadId(threadId),
			services.checkpoints.findSuspendedForThread(agentId, threadId),
		]);
		if (Object.values(checkpoint?.pendingToolCalls ?? {}).some((pending) => pending.suspended)) {
			return 'awaiting_approval';
		}
		if (
			latest?.status === 'running' &&
			Date.now() - latest.updatedAt.getTime() <= SESSION_LIVENESS_GRACE_MS
		) {
			return 'running';
		}
		if (latest?.status === 'success' && latest.hitlStatus !== 'suspended') return 'success';
		if (latest?.status === 'cancelled') return 'cancelled';
		return 'error';
	}

	async sendToRunningSession(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
		message: string,
	): Promise<boolean> {
		const services = await steeringServices();
		const thread = await this.findOwnedThread(services, projectId, caller, sessionId);
		if (!thread) return false;
		await services.queue.enqueueMcpServerMessage({
			threadId: sessionId,
			userId: caller.userId,
			resourceId: resourceIdOf(caller),
			message,
		});
		return true;
	}

	async stopSession(
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
	): Promise<boolean> {
		const services = await sessionServices();
		const thread = await this.findOwnedThread(services, projectId, caller, sessionId);
		if (!thread) return false;
		await services.sessionStop.stopSession(projectId, thread.agentId, sessionId, caller.userId);
		const suspended = await services.executions.findLatestSuspendedRun(sessionId);
		if (suspended) {
			await services.chatExecution.cancelSessionSuspension(thread.agentId, sessionId, suspended.id);
		}
		return true;
	}

	private async findOwnedThread(
		services: SessionServices,
		projectId: string,
		caller: AgentToolCaller,
		sessionId: string,
	) {
		const thread = await services.executions.findThreadById(sessionId);
		if (thread?.projectId !== projectId) return null;
		const owned = await this.ownsSession(services, {
			sessionId,
			projectId,
			agentId: thread.agentId,
			resourceId: resourceIdOf(caller),
		});
		return owned ? thread : null;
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
		keepSuspended = false,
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
		if (suspended && keepSuspended) return { status: 'success', text };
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
