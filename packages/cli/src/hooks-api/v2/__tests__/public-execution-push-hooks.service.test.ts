import type { Logger } from '@n8n/backend-common';
import type { LivePushNodeAfterContextV2, LivePushStreamChunkContextV2 } from '@n8n/hooks-api';
import { mock } from 'vitest-mock-extended';

import { PublicExecutionPushHooksService } from '../public-execution-push-hooks.service';

const baseNodeContext: LivePushNodeAfterContextV2 = {
	executionId: 'exec-1',
	workflowId: 'wf-1',
	executionKind: 'workflow_v2',
	mode: 'manual',
	nodeName: 'Edit Fields',
	stepKind: 'graph',
	viewerUserId: 'user-1',
};

const baseStreamContext: LivePushStreamChunkContextV2 = {
	executionId: 'exec-1',
	workflowId: 'wf-1',
	stepId: 'step-1',
	nodeName: 'AI Agent',
	round: 1,
	viewerUserId: 'user-1',
};

describe('PublicExecutionPushHooksService', () => {
	let logger: Logger;
	let service: PublicExecutionPushHooksService;

	beforeEach(() => {
		logger = mock<Logger>();
		service = new PublicExecutionPushHooksService(logger, 50);
	});

	describe('onBeforeNodeAfterPush', () => {
		it('allows task data unchanged when no handlers are registered', async () => {
			const taskData = {
				executionStatus: 'success',
				data: { main: [[{ json: { secret: 'x' } }]] },
			};

			const decision = await service.runBeforeNodeAfterPush(baseNodeContext, taskData);

			expect(decision).toEqual({ action: 'allow', taskData });
		});

		it('returns redacted task data when a handler redacts', async () => {
			service.onBeforeNodeAfterPush(async (_ctx, taskData) => ({
				action: 'redact',
				taskData: { ...taskData, data: { main: [[{ json: { secret: '[REDACTED]' } }]] } },
				sendDataFrame: true,
			}));

			const decision = await service.runBeforeNodeAfterPush(baseNodeContext, {
				executionStatus: 'success',
				data: { main: [[{ json: { secret: 'canary' } }]] },
			});

			expect(decision).toEqual({
				action: 'redact',
				taskData: {
					executionStatus: 'success',
					data: { main: [[{ json: { secret: '[REDACTED]' } }]] },
				},
				sendDataFrame: true,
			});
		});

		it('fails closed when a handler throws, stripping data and error and suppressing data frame', async () => {
			service.onBeforeNodeAfterPush(async () => {
				throw new Error('redaction service unavailable');
			});

			const decision = await service.runBeforeNodeAfterPush(baseNodeContext, {
				startTime: 100,
				executionIndex: 0,
				executionStatus: 'error',
				data: { main: [[{ json: { secret: 'canary' } }]] },
				error: { message: 'secret leak in error' },
			});

			expect(decision).toEqual({
				action: 'redact',
				taskData: {
					startTime: 100,
					executionIndex: 0,
					executionStatus: 'error',
				},
				sendDataFrame: false,
			});
			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		it('fails closed when a handler exceeds the timeout budget', async () => {
			service.onBeforeNodeAfterPush(async () => await new Promise(() => {}));

			const decision = await service.runBeforeNodeAfterPush(baseNodeContext, {
				startTime: 100,
				executionStatus: 'success',
				data: { main: [[{ json: { secret: 'canary' } }]] },
			});

			expect(decision).toEqual({
				action: 'redact',
				taskData: { startTime: 100, executionStatus: 'success' },
				sendDataFrame: false,
			});
		});
	});

	describe('onBeforeStreamChunkPush', () => {
		it('allows chunks when no handlers are registered', async () => {
			const decision = await service.runBeforeStreamChunkPush(baseStreamContext, 'hello');

			expect(decision).toEqual({ action: 'allow', chunk: 'hello' });
		});

		it('supports redacting and dropping chunks', async () => {
			service.onBeforeStreamChunkPush(async (_ctx, chunk) => ({
				action: 'redact',
				chunk: chunk.replace('canary', '[REDACTED]'),
			}));

			const decision = await service.runBeforeStreamChunkPush(baseStreamContext, 'token=canary');
			expect(decision).toEqual({ action: 'redact', chunk: 'token=[REDACTED]' });

			service.onBeforeStreamChunkPush(async () => ({ action: 'drop' }));
			const dropped = await service.runBeforeStreamChunkPush(baseStreamContext, 'token=canary');
			expect(dropped).toEqual({ action: 'drop' });
		});

		it('fails closed (drops chunk) when a stream handler throws', async () => {
			service.onBeforeStreamChunkPush(async () => {
				throw new Error('stream filter failed');
			});

			const decision = await service.runBeforeStreamChunkPush(baseStreamContext, 'secret');

			expect(decision).toEqual({ action: 'drop' });
			expect(logger.error).toHaveBeenCalledTimes(1);
		});
	});
});
