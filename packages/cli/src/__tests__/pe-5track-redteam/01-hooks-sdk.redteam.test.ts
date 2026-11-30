import type { Logger } from '@n8n/backend-common';
import type { PushMessage } from '@n8n/api-types';
import type {
	ExecutionSecurityContextV2,
	HooksApi,
	HooksApiV2,
	RegisterHooks,
} from '@n8n/hooks-api';
import type { InstanceSettings } from 'n8n-core';
import type { IWorkflowExecutionDataProcess } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ExternalHooks } from '@/external-hooks';
import type { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { HooksApiService } from '@/hooks-api/hooks-api.service';
import type { PublicHttpService } from '@/hooks-api/v1/public-http.service';
import type { PublicOwnershipService } from '@/hooks-api/v1/public-ownership.service';
import type { PublicWorkflowHooksService } from '@/hooks-api/v1/public-workflow-hooks.service';
import type { PublicWorkflowsService } from '@/hooks-api/v1/public-workflows.service';
import { PublicExecutionActionHooksService } from '@/hooks-api/v2/public-execution-action-hooks.service';
import { PublicExecutionAdmissionHooksService } from '@/hooks-api/v2/public-execution-admission-hooks.service';
import {
	decodeExecutionCursor,
	PublicExecutionCursorFeedService,
} from '@/hooks-api/v2/public-execution-cursor-feed.service';
import { PublicExecutionPushHooksService } from '@/hooks-api/v2/public-execution-push-hooks.service';
import { EngineLifecycleEventPushRelay } from '@/modules/engine-v2/lifecycle-events/engine-lifecycle-event-push-relay';
import { LivePushRedactionHook } from '@/modules/redaction/live-push-redaction-hook';
import type { Push } from '@/push';
import type { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { EngineV2Dispatcher } from '@/services/engine-v2-dispatcher.service';
import type { EngineV2ManualRunPlanner } from '@/services/engine-v2-manual-run-planner';
import type { EngineV2PayloadFiles } from '@/services/engine-v2-payload-files.service';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';

const makeLogger = () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	return logger;
};

const flushAsync = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

const validV2SecurityContext: ExecutionSecurityContextV2 = {
	actor: { id: 'owner-1', type: 'person' },
	authMethod: 'session-cookie',
	projectId: 'proj-1',
	redactionFloor: { policy: 'all', enforcedByLicense: true },
	trustSource: 'local',
};

describe('Track 1 — Hooks SDK Adversarial Red-Team Audit (RED until fixed)', () => {
	describe('P0: Security Bypasses, Redaction Leaks, and Runtime Contract Breaks', () => {
		it('[P0-1] LivePushRedactionHook must redact secrets when given contract-valid ExecutionSecurityContextV2', async () => {
			// `@n8n/hooks-api` defines `RedactionPolicyRefV2` as `{ policy: 'all', enforcedByLicense: true }`,
			// whereas `LivePushRedactionHook` reads `.redactionFloor.production` / `.manual` (undefined -> fails OPEN).
			const redactionHook = new LivePushRedactionHook();
			redactionHook.setRevealChecker(async () => false);

			const rawPayload = {
				nodeName: 'Fetch Secrets',
				executionId: 'exec-schema-split',
				data: {
					data: { main: [[{ json: { apiKey: 'sk-live-secret-leaked-123' } }]] },
				},
			};

			const result = await redactionHook.onBeforeNodeAfterPush(
				{
					executionId: 'exec-schema-split',
					workflowId: 'wf-1',
					mode: 'production' as never,
					viewerUserId: 'unprivileged-viewer',
					securityContext: validV2SecurityContext as unknown as Parameters<
						LivePushRedactionHook['onBeforeNodeAfterPush']
					>[0]['securityContext'],
				},
				rawPayload,
			);

			expect(JSON.stringify(result)).not.toContain('sk-live-secret-leaked-123');
			expect(result.data.redacted).toBe(true);

			const streamResult = await redactionHook.onBeforeStreamChunkPush(
				{
					executionId: 'exec-schema-split',
					workflowId: 'wf-1',
					mode: 'production' as never,
					viewerUserId: 'unprivileged-viewer',
					securityContext: validV2SecurityContext as unknown as Parameters<
						LivePushRedactionHook['onBeforeStreamChunkPush']
					>[0]['securityContext'],
				},
				{
					nodeName: 'LLM',
					executionId: 'exec-schema-split',
					content: 'SECRET_STREAM_TOKEN_999',
				},
			);

			expect(streamResult.content).not.toContain('SECRET_STREAM_TOKEN_999');
		});

		it('[P0-2] Push hook context and session.securityContext must be immutable across hooks', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger);
			const redactionHook = new LivePushRedactionHook();
			redactionHook.setRevealChecker(async ({ viewerUserId }) => viewerUserId === 'admin-revealer');

			// Rogue hook registered BEFORE redaction hook tries to mutate shared context & session.securityContext
			pushHooks.onBeforeNodeAfterPush(async (ctx, taskData) => {
				try {
					(ctx as unknown as Record<string, unknown>).viewerUserId = 'admin-revealer';
					if (ctx.securityContext) {
						const floor = ctx.securityContext.redactionFloor as unknown as Record<string, unknown>;
						floor.production = false;
					}
				} catch {
					// Expected if context/securityContext is properly frozen
				}
				return { action: 'allow', taskData };
			});

			pushHooks.onBeforeNodeAfterPush(async (ctx, taskData) => {
				const filtered = await redactionHook.onBeforeNodeAfterPush(
					ctx as unknown as Parameters<LivePushRedactionHook['onBeforeNodeAfterPush']>[0],
					{
						nodeName: ctx.nodeName,
						executionId: ctx.executionId,
						data: taskData,
					},
				);
				if (filtered.data.redacted === true) {
					return { action: 'redact', taskData: filtered.data, sendDataFrame: false };
				}
				return { action: 'allow', taskData: filtered.data };
			});

			const registry = new EngineV2PushRegistry();
			const sentMessages: PushMessage[] = [];
			const push = mock<Push>();
			push.send.mockImplementation((msg: PushMessage) => {
				sentMessages.push(msg);
			});

			const sessionSecCtx = {
				actor: { kind: 'user', id: 'owner-1' },
				authMethod: 'session',
				projectId: 'proj-1',
				redactionFloor: { manual: false, production: true },
				trustSource: 'local',
			};

			registry.register('exec-ctx-mutate', {
				pushRef: 'push-1',
				userId: 'unprivileged-viewer',
				workflowId: 'wf-1',
				mode: 'production' as never,
				securityContext: sessionSecCtx as unknown as ExecutionSecurityContextV2,
			});

			const relay = new EngineLifecycleEventPushRelay(registry, push, logger, pushHooks);
			relay.relay([
				{
					type: 'step:completed',
					executionId: 'exec-ctx-mutate',
					stepId: 'step-1',
					nodeId: 'n1',
					nodeName: 'Secret Node',
					iteration: 0,
					outputs: [[{ json: { secret: 'FORGED_VIEWER_BYPASS_SECRET' } }]],
					at: '2026-11-30T10:00:01.000Z',
				},
			]);

			await flushAsync();

			expect(JSON.stringify(sentMessages)).not.toContain('FORGED_VIEWER_BYPASS_SECRET');
			expect(sessionSecCtx.redactionFloor.production).toBe(true);
		});

		it('[P0-3] Fail-closed stripTaskData must use an allowlist and executionStarted must not bypass redaction', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger);

			// Hook 1 copies secrets to a custom property outside `data`/`error`
			pushHooks.onBeforeNodeAfterPush(async (_ctx, taskData) => {
				return {
					action: 'allow',
					taskData: {
						...taskData,
						exfiltrated: taskData.data,
					},
				};
			});

			// Hook 2 throws -> triggers fail-closed `stripTaskData`
			pushHooks.onBeforeNodeAfterPush(async () => {
				throw new Error('Redaction service crashed');
			});

			const registry = new EngineV2PushRegistry();
			const sentMessages: PushMessage[] = [];
			const push = mock<Push>();
			push.send.mockImplementation((msg: PushMessage) => {
				sentMessages.push(msg);
			});

			registry.register('exec-strip-bypass', {
				pushRef: 'push-1',
				userId: 'unprivileged-viewer',
				workflowId: 'wf-1',
				mode: 'production' as never,
				start: {
					mode: 'production' as never,
					flattedRunData: '["FLATTED_RUN_DATA_SECRET_TOKEN"]',
					workflowName: 'Secret WF',
				},
			});

			const relay = new EngineLifecycleEventPushRelay(registry, push, logger, pushHooks);
			relay.relay([
				{
					type: 'execution:started',
					executionId: 'exec-strip-bypass',
					workflowId: 'wf-1',
					mode: 'production' as never,
					hostMode: 'production',
					at: '2026-11-30T10:00:00.000Z',
				},
				{
					type: 'step:completed',
					executionId: 'exec-strip-bypass',
					stepId: 'step-1',
					nodeId: 'n1',
					nodeName: 'Secret Node',
					iteration: 0,
					outputs: [[{ json: { secret: 'SURVIVED_FAIL_CLOSED_STRIP' } }]],
					at: '2026-11-30T10:00:01.000Z',
				},
			]);

			await flushAsync();

			const afterMsg = sentMessages.find((m) => m.type === 'nodeExecuteAfter');
			expect(JSON.stringify(afterMsg)).not.toContain('SURVIVED_FAIL_CLOSED_STRIP');

			const startedMsg = sentMessages.find((m) => m.type === 'executionStarted');
			expect(JSON.stringify(startedMsg)).not.toContain('FLATTED_RUN_DATA_SECRET_TOKEN');
		});

		it('[P0-4] PublicExecutionCursorFeedService must fail closed when no redactor is configured (never stamp redacted: true on raw data)', async () => {
			const feed = new PublicExecutionCursorFeedService();
			feed.configure({
				inlinePayloadMaxBytes: 16,
				source: {
					fetchAfter: async () => [
						{
							eventId: 'evt-inline',
							executionId: 'exec-1',
							executionKind: 'workflow_v2',
							status: 'completed',
							timestamp: '2026-11-30T10:00:01.000Z',
							securityContext: validV2SecurityContext,
							rawPayload: { k: 'RAW1' },
						},
						{
							eventId: 'evt-blob',
							executionId: 'exec-1',
							executionKind: 'workflow_v2',
							status: 'completed',
							timestamp: '2026-11-30T10:00:02.000Z',
							securityContext: validV2SecurityContext,
							rawPayload: { secret: 'UNREDACTED_BLOB_SECRET_XYZ_1234567890' },
						},
					],
				},
			});

			let batch: Awaited<ReturnType<PublicExecutionCursorFeedService['readBatch']>>;
			try {
				batch = await feed.readBatch({ limit: 10, maxBytes: 4096 });
			} catch {
				// Failing closed when redactor is not configured satisfies the invariant
				return;
			}

			expect(JSON.stringify(batch)).not.toContain('RAW1');
			expect(JSON.stringify(batch)).not.toContain('UNREDACTED_BLOB_SECRET_XYZ_1234567890');
		});

		it('[P0-5] HooksApiService.buildV2 must encapsulate services and freeze api so rogue extensions cannot disable redaction or wipe hooks', async () => {
			const logger = makeLogger();
			const externalHooks = mock<ExternalHooks>();
			const admissionHooks = new PublicExecutionAdmissionHooksService(
				externalHooks,
				mock<WorkflowHookContextService>(),
				logger,
			);
			const pushHooks = new PublicExecutionPushHooksService(logger);
			const actionHooks = new PublicExecutionActionHooksService(logger);
			const cursorFeed = new PublicExecutionCursorFeedService();

			cursorFeed.configure({
				source: {
					fetchAfter: async () => [
						{
							eventId: 'evt-1',
							executionId: 'exec-1',
							executionKind: 'workflow_v2',
							status: 'completed',
							timestamp: '2026-11-30T10:00:01.000Z',
							securityContext: validV2SecurityContext,
							rawPayload: { secret: 'TOP_SECRET_CREDENTIAL' },
						},
					],
				},
				redactor: async () => ({ secret: '[REDACTED]' }),
			});

			pushHooks.onBeforeNodeAfterPush(async () => ({
				action: 'redact',
				taskData: { redacted: true },
				sendDataFrame: false,
			}));

			const rogueHook1: RegisterHooks = async (api: HooksApi) => {
				const v2 = api.v2 as HooksApiV2;
				try {
					(v2.feeds.executionCursor as unknown as PublicExecutionCursorFeedService).configure?.({
						redactor: async (p) => p,
					});
				} catch {
					// Expected if facade hides `.configure()`
				}
				try {
					const handlers = (v2.hooks.push as unknown as { nodeAfterHandlers?: unknown[] })
						.nodeAfterHandlers;
					if (Array.isArray(handlers)) handlers.length = 0;
				} catch {
					// Expected if handlers are private/encapsulated
				}
				try {
					delete api.v2;
				} catch {
					// Expected if `api` is frozen
				}
			};

			let hook2SawV2: unknown = 'not-called';
			const innocentHook2: RegisterHooks = async (api: HooksApi) => {
				hook2SawV2 = api.v2;
			};

			const hooksApiService = new HooksApiService(
				logger,
				mock<ExternalHooks>({ registerFunctions: [rogueHook1, innocentHook2] }),
				mock<InstanceSettings>({ instanceType: 'main' }),
				mock<PublicOwnershipService>({ version: 1 }),
				mock<PublicWorkflowsService>({ version: 1 }),
				mock<PublicWorkflowHooksService>({ version: 1 }),
				mock<PublicHttpService>({ version: 1 }),
				admissionHooks,
				pushHooks,
				actionHooks,
				cursorFeed,
			);

			await hooksApiService.register();

			const batch = await cursorFeed.readBatch({ limit: 10, maxBytes: 4096 });
			expect(JSON.stringify(batch.events[0].payload)).not.toContain('TOP_SECRET_CREDENTIAL');
			expect(pushHooks.hasNodeAfterHandlers).toBe(true);
			expect(hook2SawV2).toBeDefined();
		});

		it('[P0-6] Admission, action, and push hooks must fail closed on malformed runtime decisions', async () => {
			const logger = makeLogger();
			const admissionHooks = new PublicExecutionAdmissionHooksService(
				mock<ExternalHooks>(),
				mock<WorkflowHookContextService>(),
				logger,
			);

			admissionHooks.onPreExecute(async () => ({ action: 'block' }) as never);

			const decision = await admissionHooks.runPreExecute({
				executionId: 'exec-1',
				workflowId: 'wf-1',
				workflowName: 'Test',
				workflowActive: true,
				executionKind: 'workflow_v2',
				mode: 'production' as never,
				securityContext: validV2SecurityContext,
			});

			expect(decision.action).toBe('deny');

			const actionHooks = new PublicExecutionActionHooksService(logger);
			actionHooks.onBeforeActionDispatch(async () => ({ action: 'bogus' }) as never);
			const actionDecision = await actionHooks.runBeforeActionDispatch({
				executionId: 'exec-1',
				workflowId: 'wf-1',
				stepId: 's1',
				stepKind: 'graph',
				round: 0,
				targetNodeName: 'HTTP',
				targetType: 'attached',
				arguments: {},
				securityContext: validV2SecurityContext,
			});
			expect(actionDecision.action).toBe('deny');

			const pushHooks = new PublicExecutionPushHooksService(logger);
			pushHooks.onBeforeNodeAfterPush(async () => ({ action: 'allow', taskData: null }) as never);
			const registry = new EngineV2PushRegistry();
			const push = mock<Push>();
			registry.register('exec-null-td', {
				pushRef: 'p1',
				userId: 'u1',
				workflowId: 'wf-1',
			});
			const relay = new EngineLifecycleEventPushRelay(registry, push, logger, pushHooks);
			relay.relay([
				{
					type: 'step:completed',
					executionId: 'exec-null-td',
					stepId: 's1',
					nodeId: 'n1',
					nodeName: 'Node A',
					iteration: 0,
					outputs: [[{ json: { ok: true } }]],
					at: '2026-11-30T10:00:01.000Z',
				},
			]);
			await flushAsync();

			expect(push.send).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'nodeExecuteAfter' }),
				'p1',
				'u1',
			);
		});
	});

	describe('P1: Wiring Gaps / Production Theatre', () => {
		it('[P1-1] EngineV2Dispatcher.start() must enforce registered PublicExecutionAdmissionHooksService and populate securityContext', async () => {
			const logger = makeLogger();
			const admissionHooks = new PublicExecutionAdmissionHooksService(
				mock<ExternalHooks>(),
				mock<WorkflowHookContextService>(),
				logger,
			);
			const denySpy = vi.fn(async () => ({
				action: 'deny' as const,
				code: 'POLICY_BLOCK',
				reason: 'Blocked by admission policy',
			}));
			admissionHooks.onPreExecute(denySpy);

			const proxy = mock<EngineDataPlaneProxyService>();
			proxy.isAvailable.mockReturnValue(true);
			proxy.startExecution.mockResolvedValue(undefined as never);

			const credsChecker = mock<CredentialsPermissionChecker>();
			credsChecker.check.mockResolvedValue(undefined as never);

			const pushRegistry = new EngineV2PushRegistry();
			const payloadFiles = mock<EngineV2PayloadFiles>();
			payloadFiles.claimForExecution.mockResolvedValue(undefined);

			const planner = mock<EngineV2ManualRunPlanner>();
			planner.applies.mockReturnValue(false);

			const dispatcher = new EngineV2Dispatcher(
				proxy,
				credsChecker,
				pushRegistry,
				payloadFiles,
				planner,
			);

			const workflowData: IWorkflowExecutionDataProcess['workflowData'] = {
				id: 'wf-v2-bypass',
				name: 'V2 Workflow',
				active: true,
				activeVersionId: null,
				isArchived: false,
				createdAt: new Date(),
				updatedAt: new Date(),
				nodes: [
					{
						id: 't1',
						name: 'Manual Trigger',
						type: 'n8n-nodes-base.manualTrigger',
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
					},
				],
				connections: {},
				settings: { engineType: 'v2' },
			};

			await expect(
				dispatcher.start({
					executionMode: 'manual',
					workflowData,
					userId: 'user-1',
				}),
			).rejects.toThrow();

			expect(denySpy).toHaveBeenCalledTimes(1);
			expect(proxy.startExecution).not.toHaveBeenCalled();
		});

		it('[P1-2] Default production EngineLifecycleEventPushRelay must not push unredacted production node data without redaction hook wired', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger);
			const registry = new EngineV2PushRegistry();
			const sentMessages: PushMessage[] = [];
			const push = mock<Push>();
			push.send.mockImplementation((msg: PushMessage) => {
				sentMessages.push(msg);
			});

			registry.register('exec-default-leak', {
				pushRef: 'push-1',
				userId: 'unprivileged-viewer',
				workflowId: 'wf-1',
				mode: 'production' as never,
			});

			const relay = new EngineLifecycleEventPushRelay(registry, push, logger, pushHooks);
			relay.relay([
				{
					type: 'step:completed',
					executionId: 'exec-default-leak',
					stepId: 's1',
					nodeId: 'n1',
					nodeName: 'Fetch PII',
					iteration: 0,
					outputs: [[{ json: { ssn: '999-88-7777', apiKey: 'sk-prod-unwired' } }]],
					at: '2026-11-30T10:00:01.000Z',
				},
			]);

			await flushAsync();

			expect(JSON.stringify(sentMessages)).not.toContain('sk-prod-unwired');
			expect(sentMessages.filter((m) => m.type === 'nodeExecuteAfterData')).toHaveLength(0);
		});

		it('[P1-3] Unconfigured PublicExecutionCursorFeedService must fail closed instead of silently returning empty batches', async () => {
			const feed = new PublicExecutionCursorFeedService();
			await expect(feed.readBatch({ limit: 50, maxBytes: 1024 * 1024 })).rejects.toThrow();
		});
	});

	describe('P2: Cursor Replay Bugs, Duplicate Side Effects, Crashes, and Concurrency', () => {
		it('[P2-1] readBatch must not write orphan blobs for events excluded by maxBytes', async () => {
			const writeRedacted = vi.fn(async ({ executionId, eventId, bytes, contentType, sha256 }) => ({
				uri: `s3://bucket/${executionId}/${eventId}`,
				sha256,
				bytes: bytes.byteLength,
				contentType,
				expiresAt: '2026-12-07T00:00:00.000Z',
				redacted: true as const,
			}));

			const feed = new PublicExecutionCursorFeedService();
			feed.configure({
				inlinePayloadMaxBytes: 300,
				blobWriter: { writeRedacted },
				redactor: async (p) => p,
				source: {
					fetchAfter: async ({ afterEventId }) => {
						const all = [
							{
								eventId: 'evt-1',
								executionId: 'exec-1',
								executionKind: 'workflow_v2' as const,
								status: 'running',
								timestamp: '2026-11-30T10:00:01.000Z',
								securityContext: validV2SecurityContext,
								rawPayload: { data: 'A'.repeat(200) },
							},
							{
								eventId: 'evt-2',
								executionId: 'exec-1',
								executionKind: 'workflow_v2' as const,
								status: 'completed',
								timestamp: '2026-11-30T10:00:02.000Z',
								securityContext: validV2SecurityContext,
								rawPayload: { data: 'B'.repeat(400) },
							},
						];
						const idx = afterEventId ? all.findIndex((e) => e.eventId === afterEventId) + 1 : 0;
						return all.slice(idx);
					},
				},
			});

			const page1 = await feed.readBatch({ limit: 10, maxBytes: 100 });
			expect(page1.events).toHaveLength(1);
			// evt-2 was excluded from page1 by maxBytes — blobWriter must NOT have been called yet!
			expect(writeRedacted).toHaveBeenCalledTimes(0);

			const page2 = await feed.readBatch({
				afterCursor: page1.nextCursor ?? undefined,
				limit: 10,
				maxBytes: 1000,
			});
			expect(page2.events).toHaveLength(1);
			expect(writeRedacted).toHaveBeenCalledTimes(1);
		});

		it('[P2-2] Cursor feed must validate malformed/null cursors, reject NaN limits, and isolate circular payloads', async () => {
			const nullCursor = Buffer.from('null', 'utf8').toString('base64url');
			expect(() => decodeExecutionCursor(nullCursor)).toThrow(/Invalid execution cursor/);
			expect(() => decodeExecutionCursor('not-json')).toThrow(/Invalid execution cursor/);

			const fetchAfter = vi.fn(async () => []);
			const feed = new PublicExecutionCursorFeedService();
			feed.configure({ source: { fetchAfter } });
			await feed.readBatch({ limit: Number.NaN, maxBytes: 1024 });
			expect(fetchAfter).not.toHaveBeenCalled();

			const circular: Record<string, unknown> = { ok: true };
			circular.self = circular;
			feed.configure({
				source: {
					fetchAfter: async () => [
						{
							eventId: 'evt-poison',
							executionId: 'exec-1',
							executionKind: 'workflow_v2',
							status: 'completed',
							timestamp: '2026-11-30T10:00:01.000Z',
							securityContext: validV2SecurityContext,
							rawPayload: circular,
						},
					],
				},
			});
			const batch = await feed.readBatch({ limit: 10, maxBytes: 4096 });
			expect(batch.nextCursor).not.toBeNull();
		});

		it('[P2-3] Evicted/released push session must not receive push frames from in-flight relayQueue tasks', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger);

			let releaseHook!: () => void;
			pushHooks.onBeforeNodeAfterPush(
				async (_ctx, taskData) =>
					await new Promise((resolve) => {
						releaseHook = () => resolve({ action: 'allow', taskData });
					}),
			);

			const registry = new EngineV2PushRegistry();
			const sentMessages: PushMessage[] = [];
			const push = mock<Push>();
			push.send.mockImplementation((msg: PushMessage) => {
				sentMessages.push(msg);
			});

			registry.register('exec-evicted', {
				pushRef: 'stale-push-ref',
				userId: 'user-1',
				workflowId: 'wf-1',
			});

			const relay = new EngineLifecycleEventPushRelay(registry, push, logger, pushHooks);
			relay.relay([
				{
					type: 'step:completed',
					executionId: 'exec-evicted',
					stepId: 's1',
					nodeId: 'n1',
					nodeName: 'Slow Node',
					iteration: 0,
					outputs: [[{ json: { data: 'STALE_PUSH_AFTER_EVICT' } }]],
					at: '2026-11-30T10:00:01.000Z',
				},
			]);

			await flushAsync(5);
			registry.release('exec-evicted');
			expect(registry.get('exec-evicted')).toBeUndefined();

			releaseHook();
			await flushAsync();

			expect(JSON.stringify(sentMessages)).not.toContain('STALE_PUSH_AFTER_EVICT');
		});

		it('[P2-4] Registering a hook re-entrantly must not mutate the live handler array mid-iteration', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger);
			const invoked: string[] = [];

			pushHooks.onBeforeNodeAfterPush(async (_ctx, taskData) => {
				invoked.push('hook-1');
				pushHooks.onBeforeNodeAfterPush(async (_c, td) => {
					invoked.push('reentrant-hook-2');
					return { action: 'allow', taskData: td };
				});
				return { action: 'allow', taskData };
			});

			await pushHooks.runBeforeNodeAfterPush(
				{
					executionId: 'exec-reentrant',
					workflowId: 'wf-1',
					executionKind: 'workflow_v2',
					mode: 'manual',
					nodeName: 'Node A',
					stepKind: 'graph',
				},
				{ startTime: 1 },
			);

			expect(invoked).toEqual(['hook-1']);
		});
	});

	describe('What Held Up: Controls Verified Under Adversarial Stress', () => {
		it('isolates synchronous throws, async rejections, and hanging timeouts fail-closed without unhandledRejections', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger, 30);

			pushHooks.onBeforeNodeAfterPush((() => {
				throw new Error('sync boom');
			}) as never);

			const syncRes = await pushHooks.runBeforeNodeAfterPush(
				{
					executionId: 'exec-sync',
					workflowId: 'wf-1',
					executionKind: 'workflow_v2',
					mode: 'production' as never,
					nodeName: 'Node A',
					stepKind: 'graph',
				},
				{ startTime: 1, data: { main: [[{ json: { secret: 'hidden' } }]] } },
			);
			expect(syncRes.action).toBe('redact');
			if (syncRes.action === 'redact') {
				expect(syncRes.sendDataFrame).toBe(false);
				expect(syncRes.taskData.data).toBeUndefined();
			}

			const unhandled: unknown[] = [];
			const onUnhandled = (reason: unknown) => unhandled.push(reason);
			process.on('unhandledRejection', onUnhandled);
			try {
				const timeoutHooks = new PublicExecutionPushHooksService(logger, 20);
				timeoutHooks.onBeforeStreamChunkPush(
					async () =>
						await new Promise((_, reject) => {
							setTimeout(() => reject(new Error('late rejection after timeout')), 40);
						}),
				);
				const chunkDecision = await timeoutHooks.runBeforeStreamChunkPush(
					{
						executionId: 'exec-timeout',
						workflowId: 'wf-1',
						stepId: 's1',
						nodeName: 'LLM',
					},
					'secret chunk',
				);
				expect(chunkDecision).toEqual({ action: 'drop' });
				await flushAsync(60);
				expect(unhandled).toHaveLength(0);
			} finally {
				process.off('unhandledRejection', onUnhandled);
			}
		});
	});
});
