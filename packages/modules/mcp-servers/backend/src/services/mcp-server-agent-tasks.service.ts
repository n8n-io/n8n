import { Logger } from '@n8n/backend-common';
import { CacheService, UrlService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';

import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServersConfig } from '../mcp-servers.config';
import {
	AgentToolPort,
	type AgentToolAnswer,
	type AgentToolCaller,
} from '../ports/agent-tool.port';
import {
	parseTaskId,
	toTaskId,
	toTaskState,
	type TaskState,
	type TaskToolResult,
} from '../utils/mcp-server-agent-task';
import { McpServerRunCap } from './mcp-server-run-cap.service';

const TASK_TTL_MS = 24 * 60 * 60_000;
const POLL_INTERVAL_MS = 2_000;
const CACHE_PREFIX = 'mcp-servers:agent-task';

export const TASK_NOT_FOUND_MESSAGE = 'Failed to retrieve task: Task not found';

interface TaskRecord {
	serverId: string;
	userId: string;
}

export type TaskView = TaskState & {
	taskId: string;
	createdAt: string;
	lastUpdatedAt: string;
	ttlMs: number;
	pollIntervalMs: number;
};

export class TaskNotFoundError extends Error {
	constructor() {
		super(TASK_NOT_FOUND_MESSAGE);
	}
}

function readDecision(response: unknown): { approved: boolean; reason?: string } | undefined {
	if (!isRecord(response)) return undefined;
	if (response.action === 'decline' || response.action === 'cancel') {
		return { approved: false, reason: 'The user declined the action.' };
	}
	if (response.action !== 'accept' || !isRecord(response.content)) return undefined;
	const reason =
		typeof response.content.reason === 'string' && response.content.reason.trim() !== ''
			? response.content.reason.trim()
			: undefined;
	return { approved: response.content.approve === true, ...(reason && { reason }) };
}

/**
 * The MCP tasks of the agent sessions of custom MCP servers. A task is one turn of a session.
 * Its state comes from the database and the shared cache, so any main can answer.
 */
@Service()
export class McpServerAgentTasks {
	constructor(
		private readonly cache: CacheService,
		private readonly urls: UrlService,
		private readonly agents: AgentToolPort,
		private readonly runCap: McpServerRunCap,
		private readonly config: McpServersConfig,
		private readonly logger: Logger,
	) {}

	get maxRunMs() {
		return this.config.agentMaxRunMinutes * 60_000;
	}

	sessionUrl(projectId: string, agentId: string, sessionId: string): string {
		const base = this.urls.getInstanceBaseUrl().replace(/\/$/, '');
		return `${base}/projects/${projectId}/agents/${agentId}/sessions/${encodeURIComponent(sessionId)}`;
	}

	/** Registers the turn that a tool call started, and returns its first task view. */
	async register(
		server: McpServer,
		caller: AgentToolCaller,
		sessionId: string,
		startedAt: number,
		answer: Promise<AgentToolAnswer>,
	): Promise<TaskView> {
		const taskId = toTaskId(sessionId, startedAt);
		await this.cache.set(
			this.key('task', taskId),
			{ serverId: server.id, userId: caller.userId } satisfies TaskRecord,
			TASK_TTL_MS,
		);
		this.recordFailures(sessionId, answer);
		return await this.view(server, caller, taskId);
	}

	async view(server: McpServer, caller: AgentToolCaller, taskId: string): Promise<TaskView> {
		const parsed = parseTaskId(taskId);
		if (!parsed) throw new TaskNotFoundError();
		const record = await this.cache.get<TaskRecord>(this.key('task', taskId));
		if (record && (record.serverId !== server.id || record.userId !== caller.userId)) {
			throw new TaskNotFoundError();
		}
		const snapshot = await this.agents.readTurn(
			server.projectId,
			caller,
			parsed.sessionId,
			parsed.startedAt,
		);
		if (!record && !snapshot) throw new TaskNotFoundError();

		const [answered, failure] = await Promise.all([
			this.answeredToolCallIds(parsed.sessionId),
			this.cache.get<{ at: number; message: string }>(this.key('failure', parsed.sessionId)),
		]);
		const now = Date.now();
		const state = toTaskState(snapshot, {
			sessionId: parsed.sessionId,
			url: snapshot
				? this.sessionUrl(snapshot.projectId, snapshot.agentId, parsed.sessionId)
				: this.urls.getInstanceBaseUrl(),
			answeredToolCallIds: answered,
			queuedMessages: 0,
			failure: failure && failure.at >= parsed.startedAt ? failure : undefined,
			startedAt: parsed.startedAt,
			now,
		});
		return {
			taskId,
			...state,
			createdAt: new Date(parsed.startedAt).toISOString(),
			lastUpdatedAt: new Date(now).toISOString(),
			ttlMs: TASK_TTL_MS,
			pollIntervalMs: POLL_INTERVAL_MS,
		};
	}

	/**
	 * Applies the answers of the client. Each tool call takes one answer: a repeated answer,
	 * or an answer that arrives after the approval is gone, does nothing.
	 */
	async update(
		server: McpServer,
		caller: AgentToolCaller,
		taskId: string,
		responses: Record<string, unknown>,
	): Promise<void> {
		const view = await this.view(server, caller, taskId);
		const parsed = parseTaskId(taskId);
		if (!parsed || view.status !== 'input_required' || !view.inputRequests) return;
		for (const [toolCallId, response] of Object.entries(responses)) {
			if (!(toolCallId in view.inputRequests)) continue;
			const decision = readDecision(response);
			if (!decision) continue;
			const claimed = await this.claimAnswer(parsed.sessionId, toolCallId);
			if (!claimed) continue;
			const release = this.runCap.tryAcquireAgentRun(server.id);
			try {
				const answer = await this.agents.answerApproval(
					server.projectId,
					caller,
					parsed.sessionId,
					toolCallId,
					decision,
					{ maxRunMs: this.maxRunMs },
				);
				if (answer.status === 'resumed') {
					this.recordFailures(parsed.sessionId, answer.finished);
					void answer.finished.finally(() => release?.());
				} else {
					release?.();
				}
			} catch (error) {
				release?.();
				await this.recordFailure(parsed.sessionId, ensureError(error).message);
			}
		}
	}

	async cancel(server: McpServer, caller: AgentToolCaller, taskId: string): Promise<void> {
		const parsed = parseTaskId(taskId);
		if (!parsed) throw new TaskNotFoundError();
		await this.view(server, caller, taskId);
		await this.agents.stopSession(server.projectId, caller, parsed.sessionId);
	}

	private async answeredToolCallIds(sessionId: string): Promise<Set<string>> {
		const answers = await this.cache.getHash<number>(this.key('answers', sessionId));
		return new Set(Object.keys(answers ?? {}));
	}

	private async claimAnswer(sessionId: string, toolCallId: string): Promise<boolean> {
		const key = this.key('answers', sessionId);
		const answers = await this.cache.getHash<number>(key);
		if (answers && toolCallId in answers) return false;
		await this.cache.setHash(key, { [toolCallId]: Date.now() });
		await this.cache.expire(key, TASK_TTL_MS);
		return true;
	}

	private recordFailures(sessionId: string, answer: Promise<AgentToolAnswer>) {
		void answer
			.then(async (settled) => {
				if (settled.status === 'error' && settled.message) {
					await this.recordFailure(sessionId, settled.message);
				}
			})
			.catch(async (error: unknown) => {
				await this.recordFailure(sessionId, ensureError(error).message);
			});
	}

	private async recordFailure(sessionId: string, message: string) {
		try {
			await this.cache.set(
				this.key('failure', sessionId),
				{ at: Date.now(), message },
				TASK_TTL_MS,
			);
		} catch (error) {
			this.logger.warn('Could not record the failure of an agent task', {
				error: ensureError(error).message,
			});
		}
	}

	private key(kind: string, id: string) {
		return `${CACHE_PREFIX}:${kind}:${id}`;
	}
}

export function taskResultOf(view: TaskView): TaskToolResult & Record<string, unknown> {
	const { result: _result, inputRequests: _inputRequests, ...task } = view;
	return { content: [], resultType: 'task', ...task };
}
