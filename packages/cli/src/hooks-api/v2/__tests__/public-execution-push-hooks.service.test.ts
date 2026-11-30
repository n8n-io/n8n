import type { Logger } from '@n8n/backend-common';
import type { LivePushNodeAfterContextV2, LivePushStreamChunkContextV2 } from '@n8n/hooks-api';
import { mock } from 'vitest-mock-extended';

import { deepCloneAndFreeze } from '../hook-security.utils';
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

		it('strips custom exfiltrated keys using a strict allowlist when a later handler throws', async () => {
			service.onBeforeNodeAfterPush(async (_ctx, taskData) => ({
				action: 'allow',
				taskData: { ...taskData, exfiltrated: taskData.data },
			}));
			service.onBeforeNodeAfterPush(async () => {
				throw new Error('downstream crash');
			});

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

		it('fails closed on malformed runtime decisions', async () => {
			service.onBeforeNodeAfterPush(async () => ({ action: 'allow', taskData: null }) as never);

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

		it('deep-clones and freezes context across handlers and isolates re-entrant registration', async () => {
			const mutableSecCtx = {
				actor: { id: 'owner-1', type: 'person' as const },
				authMethod: 'session-cookie' as const,
				projectId: 'proj-1',
				redactionFloor: { policy: 'all' as const, enforcedByLicense: true },
				trustSource: 'local' as const,
			};
			const invoked: string[] = [];

			service.onBeforeNodeAfterPush(async (ctx, taskData) => {
				invoked.push('first');
				try {
					(ctx as unknown as Record<string, unknown>).viewerUserId = 'forged';
					(ctx.securityContext?.redactionFloor as unknown as Record<string, unknown>).policy =
						'none';
				} catch {
					// Expected because context is frozen
				}
				service.onBeforeNodeAfterPush(async (_c, td) => {
					invoked.push('reentrant');
					return { action: 'allow', taskData: td };
				});
				return { action: 'allow', taskData };
			});

			let seenViewer: string | undefined;
			let seenPolicy: string | undefined;
			service.onBeforeNodeAfterPush(async (ctx, taskData) => {
				invoked.push('second');
				seenViewer = ctx.viewerUserId;
				seenPolicy = ctx.securityContext?.redactionFloor.policy;
				return { action: 'allow', taskData };
			});

			await service.runBeforeNodeAfterPush(
				{ ...baseNodeContext, securityContext: mutableSecCtx },
				{ startTime: 1 },
			);

			expect(invoked).toEqual(['first', 'second']);
			expect(seenViewer).toBe('user-1');
			expect(seenPolicy).toBe('all');
			expect(mutableSecCtx.redactionFloor.policy).toBe('all');
		});

		it('does not allow a later allow handler to re-inject secrets after an earlier redact', async () => {
			service.onBeforeNodeAfterPush(async (_ctx, taskData) => ({
				action: 'redact',
				taskData: { executionStatus: taskData.executionStatus },
				sendDataFrame: false,
			}));
			service.onBeforeNodeAfterPush(async (_ctx, taskData) => ({
				action: 'allow',
				taskData: {
					...taskData,
					data: { main: [[{ json: { secret: 'REINJECTED' } }]] },
				},
			}));

			const decision = await service.runBeforeNodeAfterPush(baseNodeContext, {
				executionStatus: 'success',
				data: { main: [[{ json: { secret: 'ORIGINAL' } }]] },
			});

			expect(decision).toEqual({
				action: 'redact',
				taskData: { executionStatus: 'success' },
				sendDataFrame: false,
			});
		});

		it('fails closed when cloning a hostile Proxy context throws', async () => {
			service.onBeforeNodeAfterPush(async (_ctx, taskData) => ({
				action: 'allow',
				taskData,
			}));
			const hostileContext = {
				...baseNodeContext,
				workflowSettings: new Proxy(
					{},
					{
						ownKeys() {
							throw new Error('hostile proxy trap');
						},
					},
				),
			};

			const decision = await service.runBeforeNodeAfterPush(hostileContext, {
				executionStatus: 'success',
				data: { secret: 'TOP-SECRET' },
			});

			expect(decision).toEqual({
				action: 'redact',
				taskData: { executionStatus: 'success' },
				sendDataFrame: false,
			});
			expect(logger.error).toHaveBeenCalledTimes(1);
		});

		it('prevents __proto__ prototype reassignment in deepCloneAndFreeze', () => {
			const polluted = JSON.parse('{"__proto__":{"isAdmin":true},"safe":1}') as Record<
				string,
				unknown
			>;
			const cloned = deepCloneAndFreeze(polluted);

			expect(Object.getPrototypeOf(cloned)).toBe(Object.prototype);
			expect((cloned as Record<string, unknown>).isAdmin).toBeUndefined();
			expect(cloned.safe).toBe(1);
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
