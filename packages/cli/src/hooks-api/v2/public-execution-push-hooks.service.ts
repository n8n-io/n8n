import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type {
	ExecutionPushHooksV2,
	LivePushNodeAfterContextV2,
	LivePushNodeAfterDecisionV2,
	LivePushStreamChunkContextV2,
	LivePushStreamChunkDecisionV2,
} from '@n8n/hooks-api';

import { requiresRedactionForMode } from 'n8n-workflow';

type NodeAfterPushHandler = (
	context: LivePushNodeAfterContextV2,
	taskData: Record<string, unknown>,
) => Promise<LivePushNodeAfterDecisionV2>;

type StreamChunkPushHandler = (
	context: LivePushStreamChunkContextV2,
	chunk: string,
) => Promise<LivePushStreamChunkDecisionV2>;

const DEFAULT_HANDLER_TIMEOUT_MS = 5_000;

/**
 * Strict allowlist of non-sensitive `ITaskData` metadata fields preserved when
 * a push hook fails closed. Everything outside this set is stripped.
 */
const SAFE_TASK_DATA_METADATA_KEYS = [
	'startTime',
	'executionTime',
	'executionIndex',
	'executionStatus',
	'source',
	'redacted',
] as const;

import { deepCloneAndFreeze, isPlainRecord } from './hook-security.utils';

function isValidNodeAfterDecision(decision: unknown): decision is LivePushNodeAfterDecisionV2 {
	if (!isPlainRecord(decision)) return false;
	if (!isPlainRecord(decision.taskData)) return false;
	if (decision.action === 'allow') return true;
	if (decision.action === 'redact' && typeof decision.sendDataFrame === 'boolean') return true;
	return false;
}

function isValidStreamChunkDecision(decision: unknown): decision is LivePushStreamChunkDecisionV2 {
	if (!isPlainRecord(decision)) return false;
	if (decision.action === 'drop') return true;
	if (
		(decision.action === 'allow' || decision.action === 'redact') &&
		typeof decision.chunk === 'string'
	) {
		return true;
	}
	return false;
}

/**
 * Control Plane registry and fail-closed runner for {@link ExecutionPushHooksV2}.
 *
 * Any handler error or timeout fails closed: node output payloads are stripped and
 * `nodeExecuteAfterData` is suppressed, while ephemeral stream chunks are dropped.
 */
@Service()
export class PublicExecutionPushHooksService implements ExecutionPushHooksV2 {
	readonly version = 2;

	private readonly nodeAfterHandlers: NodeAfterPushHandler[] = [];

	private readonly streamChunkHandlers: StreamChunkPushHandler[] = [];

	constructor(
		private readonly logger: Logger,
		private readonly handlerTimeoutMs = DEFAULT_HANDLER_TIMEOUT_MS,
	) {}

	get hasNodeAfterHandlers(): boolean {
		return this.nodeAfterHandlers.length > 0;
	}

	get hasStreamChunkHandlers(): boolean {
		return this.streamChunkHandlers.length > 0;
	}

	onBeforeNodeAfterPush(handler: NodeAfterPushHandler): void {
		this.nodeAfterHandlers.push(handler);
	}

	onBeforeStreamChunkPush(handler: StreamChunkPushHandler): void {
		this.streamChunkHandlers.push(handler);
	}

	async runBeforeNodeAfterPush<TTaskData extends Record<string, unknown>>(
		context: LivePushNodeAfterContextV2,
		taskData: TTaskData,
	): Promise<LivePushNodeAfterDecisionV2<TTaskData>> {
		const handlers = [...this.nodeAfterHandlers];
		if (handlers.length === 0) {
			if (requiresRedactionForMode(context.securityContext, context.mode)) {
				return {
					action: 'redact',
					taskData: this.stripTaskData(taskData) as TTaskData,
					sendDataFrame: false,
				};
			}
			return { action: 'allow', taskData };
		}

		let frozenContext: LivePushNodeAfterContextV2;
		try {
			frozenContext = deepCloneAndFreeze(context);
		} catch (error) {
			this.logger.error('Failed to clone live push node-after context; failing closed', {
				executionId: context.executionId,
				nodeName: context.nodeName,
				error,
			});
			return {
				action: 'redact',
				taskData: this.stripTaskData(taskData) as TTaskData,
				sendDataFrame: false,
			};
		}

		let current: Record<string, unknown> = taskData;
		let redacted = false;
		let sendDataFrame = true;

		for (const handler of handlers) {
			try {
				const decision = await this.withTimeout(handler(frozenContext, current));
				if (!isValidNodeAfterDecision(decision)) {
					throw new Error('Push hook returned a malformed node-after decision');
				}
				if (decision.action === 'redact') {
					current = decision.taskData;
					redacted = true;
					sendDataFrame = sendDataFrame && decision.sendDataFrame;
				} else if (!redacted) {
					// Once an earlier handler redacts taskData, a later `allow` handler cannot overwrite it.
					current = decision.taskData;
				}
			} catch (error) {
				this.logger.error('Live push node-after hook failed; failing closed', {
					executionId: context.executionId,
					nodeName: context.nodeName,
					error,
				});
				return {
					action: 'redact',
					taskData: this.stripTaskData(current) as TTaskData,
					sendDataFrame: false,
				};
			}
		}

		if (redacted) {
			return {
				action: 'redact',
				taskData: current as TTaskData,
				sendDataFrame,
			};
		}

		return { action: 'allow', taskData: current as TTaskData };
	}

	async runBeforeStreamChunkPush(
		context: LivePushStreamChunkContextV2,
		chunk: string,
	): Promise<LivePushStreamChunkDecisionV2> {
		const handlers = [...this.streamChunkHandlers];
		if (handlers.length === 0) {
			if (requiresRedactionForMode(context.securityContext)) {
				return { action: 'drop' };
			}
			return { action: 'allow', chunk };
		}

		let frozenContext: LivePushStreamChunkContextV2;
		try {
			frozenContext = deepCloneAndFreeze(context);
		} catch (error) {
			this.logger.error('Failed to clone live push stream-chunk context; failing closed', {
				executionId: context.executionId,
				nodeName: context.nodeName,
				stepId: context.stepId,
				error,
			});
			return { action: 'drop' };
		}

		let current = chunk;
		let redacted = false;

		for (const handler of handlers) {
			try {
				const decision = await this.withTimeout(handler(frozenContext, current));
				if (!isValidStreamChunkDecision(decision)) {
					throw new Error('Push hook returned a malformed stream-chunk decision');
				}
				if (decision.action === 'drop') {
					return { action: 'drop' };
				}
				if (decision.action === 'redact') {
					current = decision.chunk;
					redacted = true;
				} else if (!redacted) {
					// Once an earlier handler redacts the chunk, a later `allow` handler cannot overwrite it.
					current = decision.chunk;
				}
			} catch (error) {
				this.logger.error('Live push stream-chunk hook failed; failing closed', {
					executionId: context.executionId,
					nodeName: context.nodeName,
					stepId: context.stepId,
					error,
				});
				return { action: 'drop' };
			}
		}

		return redacted ? { action: 'redact', chunk: current } : { action: 'allow', chunk: current };
	}

	stripTaskData(taskData: Record<string, unknown>): Record<string, unknown> {
		const safe: Record<string, unknown> = {};
		for (const key of SAFE_TASK_DATA_METADATA_KEYS) {
			if (Object.hasOwn(taskData, key) && taskData[key] !== undefined) {
				safe[key] = taskData[key];
			}
		}
		return safe;
	}

	private async withTimeout<T>(promise: Promise<T>): Promise<T> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			return await Promise.race([
				promise,
				new Promise<never>((_, reject) => {
					timer = setTimeout(
						() => reject(new Error(`Push hook timed out after ${this.handlerTimeoutMs}ms`)),
						this.handlerTimeoutMs,
					);
				}),
			]);
		} finally {
			if (timer) clearTimeout(timer);
		}
	}
}
