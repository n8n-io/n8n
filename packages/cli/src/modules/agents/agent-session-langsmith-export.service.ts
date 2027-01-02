import { redactDeep, redactText } from '@n8n/agents';
import type { AgentSessionLangSmithExportResponse } from '@n8n/api-types';
import { buildProxyHeaders } from '@n8n/api-types';
import { getN8nVersion, Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import type { User } from '@n8n/db';
import { Service } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { SUPPORTED_PII_CATEGORIES } from '@n8n/utils/redaction/pii-patterns';
import type { Client } from 'langsmith';
import { InstanceSettings } from 'n8n-core';
import { nanoid } from 'nanoid';
import { v5 as uuidv5 } from 'uuid';

import { ConflictError, NotFoundError, ServiceUnavailableError, UserError } from '@n8n/errors';
import { AiService } from '@/services/ai.service';
import { ProxyTokenManager } from '@/services/proxy-token-manager';
import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

import { AgentExecutionService, type ThreadDetail } from './agent-execution.service';
import type { AgentExecutionThread } from './entities/agent-execution-thread.entity';
import type { AgentExecution } from './entities/agent-execution.entity';
import type { TimelineEvent } from './execution-recorder';
import { AgentExecutionThreadRepository } from './repositories/agent-execution-thread.repository';

/** Sessions that a user sends by hand to debug them. */
const MANUAL_EXPORT_PROJECT = 'n8n-user-agents-debug';
/** Turns of agents whose owners opted in to trace collection. */
const COLLECTION_PROJECT = 'n8n-user-agents';
const COLLECTION_TAG = 'agent-trace-collection';
const MAX_RUNS_PER_BATCH = 100;
const MAX_BATCH_SIZE_BYTES = 5 * 1024 * 1024;
const MAX_FIELD_CHARS = 50_000;
const EXPORT_TIMEOUT_MS = 60_000;
const EXPORT_NAMESPACE = uuidv5('n8n-agent-session-langsmith-export', uuidv5.URL);
// `detect` includes `crypto-wallet`, so `redactText`/`redactDeep` stay on
// `@n8n/agents`, which binds the Node-only Base58Check validator.
const REDACTION_OPTIONS = {
	secrets: true,
	detect: SUPPORTED_PII_CATEGORIES,
	preserveUrlStructure: true,
	redactSensitiveKeys: true,
};

/** A session that has not finished. A collected turn leaves it out instead of failing. */
class SessionRunningError extends ConflictError {}
class SessionDataUnavailableError extends ServiceUnavailableError {}

function isUnsettledSessionError(error: unknown): boolean {
	return error instanceof SessionRunningError || error instanceof SessionDataUnavailableError;
}

type LangSmithRun = NonNullable<Parameters<Client['batchIngestRuns']>[0]['runCreates']>[number];
type DottedOrderConverter = (
	epoch: number,
	runId: string,
	executionOrder?: number,
) => { dottedOrder: string };

interface LoadedSession {
	thread: AgentExecutionThread;
	executions: AgentExecution[];
	children: LoadedSession[];
}

interface DraftRun {
	path: string;
	name: string;
	runType: 'chain' | 'llm' | 'tool';
	startTime: number;
	endTime?: number;
	inputs: Record<string, unknown>;
	outputs?: Record<string, unknown>;
	error?: string;
	metadata: Record<string, unknown>;
	children: DraftRun[];
}

interface ExportSessionInput {
	projectId: string;
	agentId: string;
	threadId: string;
	user: User;
}

interface ExportTurnInput {
	projectId: string;
	agentId: string;
	threadId: string;
	executionId: string;
	/** Subject of the AI proxy token. The proxy treats it as an opaque scope. */
	tokenSubject: string;
	/** Decides from the sub-agent's ID whether its delegated session goes into the trace. */
	includeChildSession: (agentId: string) => Promise<boolean>;
}

interface ExportDestination {
	project: string;
	/** Set on the root run only. LangSmith filters traces by their root tags. */
	rootTags?: string[];
}

interface ExportLogContext {
	projectId: string;
	agentId: string;
	threadId: string;
	executionId?: string;
}

@Service()
export class AgentSessionLangSmithExportService {
	constructor(
		private readonly logger: Logger,
		private readonly aiService: AiService,
		private readonly outboundHttp: OutboundHttp,
		private readonly agentExecutionService: AgentExecutionService,
		private readonly threadRepository: AgentExecutionThreadRepository,
		private readonly instanceSettings: InstanceSettings,
	) {}

	async exportSession(input: ExportSessionInput): Promise<AgentSessionLangSmithExportResponse> {
		this.ensureEnabled();

		const tree = await this.loadSessionTree(
			input.threadId,
			input.projectId,
			input.agentId,
			input.user.id,
			new Set(),
		);
		const draft = withThreadId(
			buildSessionRun(tree, `sessions/${tree.thread.id}`, Boolean(tree.thread.testChat)),
			tree.thread.id,
		);
		return await this.send(draft, input.user.id, input, { project: MANUAL_EXPORT_PROJECT });
	}

	/**
	 * Exports one finished turn as its own trace, with the sub-agent sessions
	 * that the turn delegated to. Runs without a signed-in user, so it reads a
	 * private session through its owner.
	 */
	async exportTurn(input: ExportTurnInput): Promise<AgentSessionLangSmithExportResponse> {
		this.ensureEnabled();

		const thread = await this.threadRepository.findOneBy({ id: input.threadId });
		if (!thread) throw new NotFoundError(`Thread "${input.threadId}" not found`);
		const accessUserId = thread.ownerId ?? '';
		const detail = await this.agentExecutionService.getThreadDetail(
			input.threadId,
			input.projectId,
			input.agentId,
			accessUserId,
		);
		const execution = detail?.executions.find(({ id }) => id === input.executionId);
		if (!detail || !execution) {
			throw new NotFoundError(`Turn "${input.executionId}" not found`);
		}
		this.ensureSettled({ thread: detail.thread, executions: [execution] });

		const children = await this.loadDelegatedChildren(
			detail.thread,
			execution,
			accessUserId,
			input.includeChildSession,
		);
		const turn = buildTurnRun(detail.thread, execution, children);
		const draft = withThreadId(
			{
				...turn,
				metadata: {
					...turn.metadata,
					// Kept apart from `source`, which says where the turn came from (chat, task, …).
					traceCollection: true,
					instanceId: this.instanceSettings.instanceId,
				},
			},
			detail.thread.id,
		);
		return await this.send(draft, input.tokenSubject, input, {
			project: COLLECTION_PROJECT,
			rootTags: [COLLECTION_TAG, `agent:${input.agentId}`],
		});
	}

	private async send(
		draft: DraftRun,
		tokenSubject: string,
		logContext: ExportLogContext,
		destination: ExportDestination,
	): Promise<AgentSessionLangSmithExportResponse> {
		const traceId = uuidv5(canonicalSerialize(draft), EXPORT_NAMESPACE);
		const { convertToDottedOrderFormat } = await import('langsmith/run_trees');
		const runs = materializeRuns(draft, traceId, convertToDottedOrderFormat, destination);
		const startedAt = Date.now();
		let batchCount = 0;

		try {
			const batches = batchRuns(runs);
			batchCount = batches.length;
			const client = await this.createClient(tokenSubject);
			await sendBatchesWithTimeout(client, batches);
		} catch (error) {
			this.logger.error('Failed to export agent session to LangSmith', {
				projectId: logContext.projectId,
				agentId: logContext.agentId,
				threadId: logContext.threadId,
				...(logContext.executionId ? { executionId: logContext.executionId } : {}),
				runCount: runs.length,
				batchCount,
				elapsedMs: Date.now() - startedAt,
				error: error instanceof Error ? error.message : String(error),
			});
			throw new ServiceUnavailableError("Session couldn't be sent to LangSmith. Try again.");
		}

		return { traceId };
	}

	/**
	 * Loads the sub-agent sessions that one turn delegated to. A session is left
	 * out when its agent did not opt in, or when it has not finished yet.
	 */
	private async loadDelegatedChildren(
		thread: AgentExecutionThread,
		execution: AgentExecution,
		accessUserId: string,
		includeChildSession: ExportTurnInput['includeChildSession'],
	): Promise<Map<string, LoadedSession>> {
		const delegatedIds = new Set(
			(execution.timeline ?? []).map(delegatedChildThreadId).filter((id) => id !== undefined),
		);
		const children = new Map<string, LoadedSession>();
		if (delegatedIds.size === 0) return children;

		const childThreads = await this.threadRepository.findByParentThreadId(
			thread.id,
			thread.projectId,
		);
		for (const child of childThreads) {
			if (!delegatedIds.has(child.id)) continue;
			this.ensureValidChildLink(child, thread);
			if (!(await includeChildSession(child.agentId))) continue;
			try {
				children.set(
					child.id,
					await this.loadSessionTree(
						child.id,
						thread.projectId,
						child.agentId,
						accessUserId,
						new Set([thread.id]),
						includeChildSession,
					),
				);
			} catch (error) {
				if (!isUnsettledSessionError(error)) throw error;
				this.logger.debug('Left an unfinished sub-agent session out of a collected turn', {
					threadId: child.id,
				});
			}
		}
		return children;
	}

	private ensureValidChildLink(child: AgentExecutionThread, parent: AgentExecutionThread) {
		if (
			child.parentThreadId !== parent.id ||
			child.parentAgentId !== parent.agentId ||
			child.projectId !== parent.projectId
		) {
			throw new ConflictError('Agent session child link is invalid');
		}
	}

	private ensureEnabled() {
		if (!this.aiService.isProxyEnabled()) {
			throw new NotFoundError('LangSmith debug export is not enabled');
		}
	}

	private async loadSessionTree(
		threadId: string,
		projectId: string,
		agentId: string,
		userId: string,
		visited: Set<string>,
		/** Without it, every nested session is included, as in a manual export. */
		includeChildSession?: ExportTurnInput['includeChildSession'],
	): Promise<LoadedSession> {
		if (visited.has(threadId)) {
			throw new ConflictError('Agent session contains a cyclic child link');
		}
		visited.add(threadId);

		const detail = await this.agentExecutionService.getThreadDetail(
			threadId,
			projectId,
			agentId,
			userId,
		);
		if (!detail) {
			throw new NotFoundError(`Thread "${threadId}" not found`);
		}
		this.ensureSettled(detail);

		const childThreads = await this.threadRepository.findByParentThreadId(threadId, projectId);
		const children: LoadedSession[] = [];
		for (const child of childThreads) {
			this.ensureValidChildLink(child, detail.thread);
			if (includeChildSession && !(await includeChildSession(child.agentId))) continue;
			children.push(
				await this.loadSessionTree(
					child.id,
					projectId,
					child.agentId,
					userId,
					visited,
					includeChildSession,
				),
			);
		}

		return { ...detail, children };
	}

	private ensureSettled(detail: ThreadDetail) {
		if (detail.executions.some((execution) => execution.status === 'running')) {
			throw new SessionRunningError('Session is still running');
		}
		if (
			detail.executions.some(
				(execution) => execution.storedAt !== 'db' && execution.timeline === null,
			)
		) {
			throw new SessionDataUnavailableError(
				"Session couldn't be exported because some execution data is unavailable. Try again.",
			);
		}
	}

	private async createClient(tokenSubject: string): Promise<Client> {
		const proxyClient = await this.aiService.getClient();
		const proxyBaseUrl = proxyClient.getApiProxyBaseUrl().replace(/\/$/, '');
		const tokenManager = new ProxyTokenManager(async () => {
			return await proxyClient.getBuilderApiProxyToken(
				{ id: tokenSubject },
				{ userMessageId: nanoid() },
			);
		});
		const proxyHeaders = buildProxyHeaders({
			feature: 'agent-builder',
			n8nVersion: getN8nVersion(),
		});
		const transportFetch = createAiProxyFetch(this.outboundHttp);
		const fetchImplementation: typeof globalThis.fetch = async (request, init) => {
			const headers = new Headers(init?.headers);
			const authHeaders = await tokenManager.getAuthHeaders();
			for (const [key, value] of Object.entries({ ...proxyHeaders, ...authHeaders })) {
				headers.set(key, value);
			}
			if (!headers.has('Accept-Encoding')) {
				headers.set('Accept-Encoding', 'gzip, deflate');
			}
			const response = await transportFetch(request, { ...init, headers });
			return response.status === 409
				? new Response(null, { status: 200, statusText: 'OK (409 suppressed)' })
				: response;
		};
		const { Client: LangSmithClient } = await import('langsmith');
		return new LangSmithClient({
			apiUrl: proxyBaseUrl + '/langsmith',
			apiKey: '-',
			autoBatchTracing: false,
			fetchImplementation,
		});
	}
}

function buildSessionRun(session: LoadedSession, path: string, isTestChat: boolean): DraftRun {
	const matchedChildren = new Set<string>();
	const childSessions = new Map(session.children.map((child) => [child.thread.id, child]));
	const executionRuns = session.executions.map((execution) =>
		buildExecutionRun(execution, path, childSessions, matchedChildren, isTestChat),
	);
	const unmatchedChildren = session.children
		.filter((child) => !matchedChildren.has(child.thread.id))
		.map((child) => buildSessionRun(child, `${path}/children/${child.thread.id}`, isTestChat));
	const startTime =
		session.executions[0]?.startedAt?.getTime() ??
		session.executions[0]?.createdAt.getTime() ??
		session.thread.createdAt.getTime();
	const lastExecution = session.executions.at(-1);
	const endTime =
		lastExecution?.stoppedAt?.getTime() ??
		lastExecution?.updatedAt.getTime() ??
		session.thread.updatedAt.getTime();

	return truncateDraftRun({
		path,
		name: `Agent session: ${session.thread.agentName}`,
		runType: 'chain',
		startTime,
		endTime,
		inputs: {
			title: session.thread.title,
			taskId: session.thread.taskId,
		},
		outputs: {
			executionCount: session.executions.length,
			childSessionCount: session.children.length,
		},
		metadata: sessionMetadata(session.thread, isTestChat),
		children: [...executionRuns, ...unmatchedChildren],
	});
}

function sessionMetadata(
	thread: AgentExecutionThread,
	isTestChat: boolean,
): Record<string, unknown> {
	return {
		n8nVersion: getN8nVersion(),
		threadId: thread.id,
		agentId: thread.agentId,
		agentName: thread.agentName,
		projectId: thread.projectId,
		parentThreadId: thread.parentThreadId,
		parentAgentId: thread.parentAgentId,
		sessionNumber: thread.sessionNumber,
		taskId: thread.taskId,
		taskVersionId: thread.taskVersionId,
		isTestChat,
		totalPromptTokens: thread.totalPromptTokens,
		totalCompletionTokens: thread.totalCompletionTokens,
		totalCost: thread.totalCost,
		totalDuration: thread.totalDuration,
	};
}

/** A turn as the root run. It carries the session metadata, because no session run wraps it. */
function buildTurnRun(
	thread: AgentExecutionThread,
	execution: AgentExecution,
	children: Map<string, LoadedSession>,
): DraftRun {
	const isTestChat = Boolean(thread.testChat);
	const run = buildExecutionRun(
		execution,
		`sessions/${thread.id}`,
		children,
		new Set(),
		isTestChat,
	);
	return { ...run, metadata: { ...sessionMetadata(thread, isTestChat), ...run.metadata } };
}

/** Writes the root `thread_id` on every run of the trace so LangSmith groups turns into a thread. */
function withThreadId(run: DraftRun, threadId: string): DraftRun {
	return {
		...run,
		metadata: { ...run.metadata, thread_id: threadId },
		children: run.children.map((child) => withThreadId(child, threadId)),
	};
}

function buildExecutionRun(
	execution: AgentExecution,
	sessionPath: string,
	childSessions: Map<string, LoadedSession>,
	matchedChildren: Set<string>,
	isTestChat: boolean,
): DraftRun {
	const path = `${sessionPath}/executions/${execution.id}`;
	const events = execution.timeline ?? [];
	const children = events.map((event, index) => {
		const eventRun = truncateDraftRun(buildEventRun(event, execution, `${path}/events/${index}`));
		const childThreadId = delegatedChildThreadId(event);
		const childSession = childThreadId ? childSessions.get(childThreadId) : undefined;
		if (childSession && !matchedChildren.has(childSession.thread.id)) {
			matchedChildren.add(childSession.thread.id);
			eventRun.children.push(
				buildSessionRun(
					childSession,
					`${eventRun.path}/children/${childSession.thread.id}`,
					isTestChat,
				),
			);
		}
		return eventRun;
	});
	const startTime = execution.startedAt?.getTime() ?? execution.createdAt.getTime();
	const endTime = execution.stoppedAt?.getTime() ?? execution.updatedAt.getTime();

	return truncateDraftRun({
		path,
		name: 'Agent turn',
		runType: 'chain',
		startTime,
		endTime,
		inputs: {
			message: execution.userMessage,
			attachments: execution.attachments,
		},
		outputs: { status: execution.status },
		error: execution.error ?? undefined,
		metadata: executionMetadata(execution),
		children,
	});
}

function buildEventRun(event: TimelineEvent, execution: AgentExecution, path: string): DraftRun {
	switch (event.type) {
		case 'input':
			return {
				path,
				name: 'Additional user input',
				runType: 'chain',
				startTime: event.timestamp,
				endTime: event.timestamp,
				inputs: {
					message: execution.inputMessages?.find(({ id }) => id === event.messageId),
				},
				outputs: {},
				metadata: {},
				children: [],
			};
		case 'background-task-signal':
			return buildBackgroundTaskSignalRun(event, path);
		case 'text':
			return buildTextRun(event, execution, path);
		case 'reasoning':
			return buildReasoningRun(event, path);
		case 'suspension':
			return buildSuspensionRun(event, path);
		case 'hitl-response':
			return buildHitlResponseRun(event, path);
		case 'host-event':
			return buildHostEventRun(event, path);
		case 'tool-call':
			return buildToolCallRun(event, path);
		case 'guardrail':
			return {
				path,
				name: 'Guardrail stop',
				runType: 'chain',
				startTime: event.timestamp,
				endTime: event.timestamp,
				inputs: { code: event.code },
				outputs: { status: 'stopped' },
				metadata: {},
				children: [],
			};
	}
}

function buildBackgroundTaskSignalRun(
	event: Extract<TimelineEvent, { type: 'background-task-signal' }>,
	path: string,
): DraftRun {
	return {
		path,
		name: 'Background task results received',
		runType: 'chain',
		startTime: event.timestamp,
		endTime: event.timestamp,
		inputs: { tasks: event.signal.tasks },
		outputs: {},
		metadata: {},
		children: [],
	};
}

function buildTextRun(
	event: Extract<TimelineEvent, { type: 'text' }>,
	execution: AgentExecution,
	path: string,
): DraftRun {
	return {
		path,
		name: 'Agent response',
		runType: 'llm',
		startTime: event.timestamp,
		endTime: event.endTime ?? event.timestamp,
		inputs: {},
		outputs: { text: event.content },
		metadata: executionUsageMetadata(execution),
		children: [],
	};
}

function buildReasoningRun(
	event: Extract<TimelineEvent, { type: 'reasoning' }>,
	path: string,
): DraftRun {
	return {
		path,
		name: 'Reasoning',
		runType: 'chain',
		startTime: event.timestamp,
		endTime: event.endTime ?? event.timestamp,
		inputs: {},
		outputs: { content: event.content },
		metadata: {},
		children: [],
	};
}

function buildSuspensionRun(
	event: Extract<TimelineEvent, { type: 'suspension' }>,
	path: string,
): DraftRun {
	return {
		path,
		name: 'Suspension',
		runType: 'chain',
		startTime: event.timestamp,
		endTime: event.timestamp,
		inputs: {
			toolName: event.toolName,
			toolCallId: event.toolCallId,
		},
		outputs: { status: 'suspended' },
		metadata: {},
		children: [],
	};
}

function buildHitlResponseRun(
	event: Extract<TimelineEvent, { type: 'hitl-response' }>,
	path: string,
): DraftRun {
	return {
		path,
		name: 'HITL response',
		runType: 'chain',
		startTime: event.timestamp,
		endTime: event.timestamp,
		inputs: { toolCallId: event.toolCallId },
		outputs: toRecord(event.response),
		metadata: {},
		children: [],
	};
}

function buildHostEventRun(
	event: Extract<TimelineEvent, { type: 'host-event' }>,
	path: string,
): DraftRun {
	return {
		path,
		name: `Host event: ${event.name}`,
		runType: 'chain',
		startTime: event.timestamp,
		endTime: event.timestamp,
		inputs: {},
		outputs: { payload: event.payload },
		metadata: event.key !== undefined ? { key: event.key } : {},
		children: [],
	};
}

function buildToolCallRun(
	event: Extract<TimelineEvent, { type: 'tool-call' }>,
	path: string,
): DraftRun {
	return {
		path,
		name: event.name,
		runType: 'tool',
		startTime: event.startTime,
		endTime: event.endTime,
		inputs: toRecord(event.input),
		outputs: {
			...toRecord(event.output),
			...(event.childTrace ? { childTrace: event.childTrace } : {}),
		},
		error: event.success ? undefined : toolError(event.output),
		metadata: {
			kind: event.kind,
			toolCallId: event.toolCallId,
			success: event.success,
			workflowId: event.workflowId,
			workflowName: event.workflowName,
			workflowExecutionId: event.workflowExecutionId,
			triggerType: event.triggerType,
			nodeType: event.nodeType,
			nodeTypeVersion: event.nodeTypeVersion,
			nodeDisplayName: event.nodeDisplayName,
			nodeParameters: event.nodeParameters,
		},
		children: [],
	};
}

function executionMetadata(execution: AgentExecution): Record<string, unknown> {
	return {
		executionId: execution.id,
		status: execution.status,
		hitlStatus: execution.hitlStatus,
		source: execution.source,
		storedAt: execution.storedAt,
		...executionUsageMetadata(execution),
	};
}

function executionUsageMetadata(execution: AgentExecution): Record<string, unknown> {
	return {
		model: execution.model,
		promptTokens: execution.promptTokens,
		completionTokens: execution.completionTokens,
		totalTokens: execution.totalTokens,
		cost: execution.cost,
		duration: execution.duration,
	};
}

function delegatedChildThreadId(event: TimelineEvent): string | undefined {
	if (event.type !== 'tool-call' || event.name !== 'delegate_subagent') return undefined;
	if (!isRecord(event.output)) return undefined;
	const { threadId } = event.output;
	return typeof threadId === 'string' ? threadId : undefined;
}

function toolError(output: unknown): string {
	if (typeof output === 'string') return output;
	if (isRecord(output)) {
		if (typeof output.error === 'string') return output.error;
		if (typeof output.message === 'string') return output.message;
	}
	return 'Tool call failed';
}

function toRecord(value: unknown): Record<string, unknown> {
	return isRecord(value) ? value : { value };
}

function truncateDraftRun(run: DraftRun): DraftRun {
	return {
		...run,
		inputs: truncateRecord(sanitizeRecord(run.inputs)),
		outputs: run.outputs ? truncateRecord(sanitizeRecord(run.outputs)) : undefined,
		error: run.error ? truncateText(scrubText(run.error)) : undefined,
	};
}

function truncateRecord(value: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, truncateValue(item)]));
}

function truncateValue(value: unknown): unknown {
	if (typeof value === 'string') return truncateText(value);
	if (Array.isArray(value)) return value.map(truncateValue);
	if (isRecord(value)) return truncateRecord(value);
	return value;
}

function truncateText(value: string): string {
	if (value.length <= MAX_FIELD_CHARS) return value;
	return `${value.slice(0, MAX_FIELD_CHARS)}… [truncated ${value.length - MAX_FIELD_CHARS} chars]`;
}

function materializeRuns(
	root: DraftRun,
	traceId: string,
	convertToDottedOrderFormat: DottedOrderConverter,
	destination: ExportDestination,
): LangSmithRun[] {
	const runs: LangSmithRun[] = [];

	const visit = (
		draft: DraftRun,
		parentRunId: string | undefined,
		parentDottedOrder: string | undefined,
		siblingOrder: number,
	) => {
		const id = parentRunId ? uuidv5(draft.path, traceId) : traceId;
		const segment = convertToDottedOrderFormat(draft.startTime, id, siblingOrder).dottedOrder;
		const dottedOrder = parentDottedOrder ? `${parentDottedOrder}.${segment}` : segment;
		const sanitized = {
			name: scrubText(draft.name),
			inputs: sanitizeRecord(draft.inputs),
			outputs: draft.outputs ? sanitizeRecord(draft.outputs) : undefined,
			error: draft.error ? scrubText(draft.error) : undefined,
			extra: { metadata: sanitizeRecord(draft.metadata) },
		};
		runs.push({
			...sanitized,
			id,
			trace_id: traceId,
			parent_run_id: parentRunId,
			dotted_order: dottedOrder,
			run_type: draft.runType,
			start_time: draft.startTime,
			end_time: draft.endTime,
			session_name: destination.project,
			...(!parentRunId && destination.rootTags ? { tags: destination.rootTags } : {}),
		});

		draft.children.forEach((child, index) => {
			visit(child, id, dottedOrder, index + 1);
		});
	};

	visit(root, undefined, undefined, 1);
	return runs;
}

function batchRuns(runs: LangSmithRun[]): LangSmithRun[][] {
	const batches: LangSmithRun[][] = [];
	let batch: LangSmithRun[] = [];
	const emptyBatchSize = serializedSize({ post: [], patch: [] });
	let batchSize = emptyBatchSize;

	for (const run of runs) {
		const separatorSize = batch.length > 0 ? 1 : 0;
		const runSize = serializedSize(run);
		if (emptyBatchSize + runSize > MAX_BATCH_SIZE_BYTES) {
			throw new UserError('LangSmith run exceeds maximum batch size');
		}
		if (
			batch.length > 0 &&
			(batch.length >= MAX_RUNS_PER_BATCH ||
				batchSize + separatorSize + runSize > MAX_BATCH_SIZE_BYTES)
		) {
			batches.push(batch);
			batch = [];
			batchSize = emptyBatchSize;
		}

		batch.push(run);
		batchSize += (batch.length > 1 ? 1 : 0) + runSize;
	}

	if (batch.length > 0) batches.push(batch);
	return batches;
}

function serializedSize(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value) ?? '');
}

async function sendBatchesWithTimeout(client: Client, batches: LangSmithRun[][]): Promise<void> {
	let timedOut = false;
	let timeoutId: NodeJS.Timeout | undefined;
	const timeoutPromise = new Promise<never>((_, reject) => {
		timeoutId = setTimeout(() => {
			timedOut = true;
			reject(new ServiceUnavailableError("Session couldn't be sent to LangSmith. Try again."));
		}, EXPORT_TIMEOUT_MS);
	});
	const uploadPromise = (async () => {
		for (const batch of batches) {
			if (timedOut) return;
			await client.batchIngestRuns({ runCreates: batch });
		}
	})();

	try {
		// The client cannot abort an in-flight batch; `timedOut` prevents the next one from starting.
		await Promise.race([uploadPromise, timeoutPromise]);
	} finally {
		if (timeoutId) clearTimeout(timeoutId);
	}
}

function sanitizeRecord(value: Record<string, unknown>): Record<string, unknown> {
	const sanitized = redactDeep(value, REDACTION_OPTIONS).value;
	return isRecord(sanitized) ? sanitized : {};
}

function scrubText(value: string): string {
	return redactText(value, REDACTION_OPTIONS).text;
}

function canonicalSerialize(value: DraftRun): string {
	return (
		JSON.stringify(value, (_key, item: unknown) =>
			isRecord(item)
				? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)))
				: item,
		) ?? '{}'
	);
}
