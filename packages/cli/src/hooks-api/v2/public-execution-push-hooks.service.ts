import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type {
	ExecutionPushHooksV2,
	LivePushNodeAfterContextV2,
	LivePushNodeAfterDecisionV2,
	LivePushStreamChunkContextV2,
	LivePushStreamChunkDecisionV2,
} from '@n8n/hooks-api';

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
		if (this.nodeAfterHandlers.length === 0) {
			return { action: 'allow', taskData };
		}

		let current: Record<string, unknown> = taskData;
		let redacted = false;
		let sendDataFrame = true;

		for (const handler of this.nodeAfterHandlers) {
			try {
				const decision = await this.withTimeout(handler(context, current));
				current = decision.taskData;
				if (decision.action === 'redact') {
					redacted = true;
					sendDataFrame = sendDataFrame && decision.sendDataFrame;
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
		if (this.streamChunkHandlers.length === 0) {
			return { action: 'allow', chunk };
		}

		let current = chunk;
		let redacted = false;

		for (const handler of this.streamChunkHandlers) {
			try {
				const decision = await this.withTimeout(handler(context, current));
				if (decision.action === 'drop') {
					return { action: 'drop' };
				}
				current = decision.chunk;
				if (decision.action === 'redact') {
					redacted = true;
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

	private stripTaskData(taskData: Record<string, unknown>): Record<string, unknown> {
		const { data: _data, error: _error, ...metadata } = taskData;
		return metadata;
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
