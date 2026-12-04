import { Logger } from '@n8n/backend-common';
import { CacheService, UrlService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { isRecord } from '@n8n/utils/is-record';

import type { McpServer } from '../database/entities/mcp-server.entity';
import { McpServerToolCallRepository } from '../database/repositories/mcp-server-tool-call.repository';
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
const LOG_ROW_WINDOW_MS = 60_000;

export const TASK_NOT_FOUND_MESSAGE = 'Failed to retrieve task: Task not found';

interface TaskRecord {
	serverId: string;
	userId: string;
	sessionNote?: string;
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

function failureMessageOf(state: TaskState): string {
	if (state.status === 'cancelled') return 'The session was stopped.';
	const body = jsonOf(state.result?.content[0]?.text);
	return isRecord(body) && typeof body.error === 'string' ? body.error : 'The agent task failed.';
}

function jsonOf(text: string | undefined): unknown {
	if (!text) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

function readDecision(response: unknown): { approved: boolean; reason?: string } | undefined {
	if (!isRecord(response)) return undefined;
	const content = isRecord(response.content) ? response.content : {};
	const note = [content.note, content.reason]
		.find((value): value is string => typeof value === 'string' && value.trim() !== '')
		?.trim();
	if (response.action === 'decline' || response.action === 'cancel') {
		return { approved: false, reason: note ?? 'The user declined the action.' };
	}
	if (response.action !== 'accept') return undefined;
	return { approved: content.approve !== false, ...(note && { reason: note }) };
}

@Service()
export class McpServerAgentTasks {
	constructor(
		private readonly cache: CacheService,
		private readonly urls: UrlService,
		private readonly agents: AgentToolPort,
		private readonly runCap: McpServerRunCap,
		private readonly config: McpServersConfig,
		private readonly toolCalls: McpServerToolCallRepository,
		private readonly logger: Logger,
	) {}

	get maxRunMs() {
		return this.config.agentMaxRunMinutes * 60_000;
	}

	sessionUrl(projectId: string, agentId: string, sessionId: string): string {
		const base = this.urls.getInstanceBaseUrl().replace(/\/$/, '');
		return `${base}/projects/${projectId}/agents/${agentId}/sessions/${encodeURIComponent(sessionId)}`;
	}

	async register(
		server: McpServer,
		caller: AgentToolCaller,
		sessionId: string,
		startedAt: number,
		answer: Promise<AgentToolAnswer>,
		sessionNote?: string,
	): Promise<TaskView> {
		const taskId = toTaskId(sessionId, startedAt);
		await this.cache.set(
			this.key('task', taskId),
			{ serverId: server.id, userId: caller.userId, sessionNote } satisfies TaskRecord,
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

		const [answers, failure] = await Promise.all([
			this.answers(parsed.sessionId),
			this.cache.get<{ at: number; message: string }>(this.key('failure', parsed.sessionId)),
		]);
		const now = Date.now();
		const state = toTaskState(snapshot, {
			sessionId: parsed.sessionId,
			url: snapshot
				? this.sessionUrl(snapshot.projectId, snapshot.agentId, parsed.sessionId)
				: this.urls.getInstanceBaseUrl(),
			...answers,
			sessionNote: record?.sessionNote,
			queuedMessages: snapshot?.queuedMessages ?? 0,
			failure: failure && failure.at >= parsed.startedAt ? failure : undefined,
			startedAt: parsed.startedAt,
			now,
		});
		if (state.status === 'completed' || state.status === 'cancelled') {
			const latest = snapshot?.executions.at(-1);
			await this.finishLogRow(server.id, taskId, parsed, state, {
				endedAt: latest ? (latest.stoppedAt ?? latest.updatedAt) : now,
			});
		}
		return {
			taskId,
			...state,
			createdAt: new Date(parsed.startedAt).toISOString(),
			lastUpdatedAt: new Date(now).toISOString(),
			ttlMs: TASK_TTL_MS,
			pollIntervalMs: POLL_INTERVAL_MS,
		};
	}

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
					await this.recordFailure(
						parsed.sessionId,
						'The approval is no longer available, for example because the session was stopped.',
					);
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
		await this.finishLogRow(
			server.id,
			taskId,
			parsed,
			{ status: 'cancelled' },
			{
				endedAt: Date.now(),
			},
		);
	}

	private async finishLogRow(
		serverId: string,
		taskId: string,
		task: { sessionId: string; startedAt: number },
		state: TaskState,
		{ endedAt }: { endedAt: number },
	) {
		const key = this.key('logged', taskId);
		try {
			if (await this.cache.get<boolean>(key)) return;
			const failed = state.status === 'cancelled' || state.result?.isError === true;
			const finished = await this.toolCalls.finishUnfinishedAgentCall(
				serverId,
				task.sessionId,
				{ from: new Date(task.startedAt - LOG_ROW_WINDOW_MS), to: new Date(task.startedAt) },
				{
					status: failed ? 'error' : 'success',
					durationMs: Math.max(0, endedAt - task.startedAt),
					errorMessage: failed ? failureMessageOf(state) : null,
				},
			);
			if (finished) await this.cache.set(key, true, TASK_TTL_MS);
		} catch (error) {
			this.logger.warn('Could not finish the log row of an agent task', {
				error: ensureError(error).message,
			});
		}
	}

	private async answers(sessionId: string) {
		const answers =
			(await this.cache.get<Record<string, number>>(this.key('answers', sessionId))) ?? {};
		const times = Object.values(answers);
		return {
			answeredToolCallIds: new Set(Object.keys(answers)),
			...(times.length > 0 && { answeredAt: Math.max(...times) }),
		};
	}

	private async claimAnswer(sessionId: string, toolCallId: string): Promise<boolean> {
		const key = this.key('answers', sessionId);
		const answers = (await this.cache.get<Record<string, number>>(key)) ?? {};
		if (toolCallId in answers) return false;
		await this.cache.set(key, { ...answers, [toolCallId]: Date.now() }, TASK_TTL_MS);
		return true;
	}

	private recordFailures(sessionId: string, answer: Promise<AgentToolAnswer>) {
		void answer
			.then(async (settled) => {
				if (settled.status === 'error') {
					await this.recordFailure(
						sessionId,
						settled.message ??
							'The agent failed. A builder of the server can see the details in the session.',
					);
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
