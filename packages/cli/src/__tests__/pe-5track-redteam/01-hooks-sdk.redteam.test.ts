import type { Logger } from '@n8n/backend-common';
import type { PushMessage } from '@n8n/api-types';
import type { LifecycleEvent } from '@n8n/engine';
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
import { RedactingPayloadGuard } from '@/modules/redaction/redacting-payload-guard';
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

describe('Track 1 — Hooks SDK Adversarial Red-Team Audit', () => {
	describe('P0: Security Bypasses, Redaction Leaks, and Runtime Contract Breaks', () => {
		it('[P0-1] EXPLOIT: LivePushRedactionHook fails OPEN when given contract-valid ExecutionSecurityContextV2', async () => {
			// `@n8n/hooks-api` defines `RedactionPolicyRefV2` as `{ policy: 'all', enforcedByLicense: true }`,
			// whereas `LivePushRedactionHook` reads `.redactionFloor.production` / `.manual` (both `undefined` -> falsy).
			const redactionHook = new LivePushRedactionHook();
			redactionHook.setRevealChecker(async () => false); // Nobody can reveal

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
					mode: 'production',
					viewerUserId: 'unprivileged-viewer',
					// Valid ExecutionSecurityContextV2 from `@n8n/hooks-api`
					securityContext: validV2SecurityContext as unknown as Parameters<
						LivePushRedactionHook['onBeforeNodeAfterPush']
					>[0]['securityContext'],
				},
				rawPayload,
			);

			// BUG PROVEN: Fails OPEN — secret is returned unredacted to an unprivileged viewer!
			expect(JSON.stringify(result)).toContain('sk-live-secret-leaked-123');
			expect(result.data.redacted).toBeUndefined();

			// Same fail-open on stream chunks:
			const streamResult = await redactionHook.onBeforeStreamChunkPush(
				{
					executionId: 'exec-schema-split',
					workflowId: 'wf-1',
					mode: 'production',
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

			expect(streamResult.content).toBe('SECRET_STREAM_TOKEN_999');
		});

		it('[P0-2] EXPLOIT: Shared mutable context lets an earlier hook forge viewerUserId and corrupt session.securityContext', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger);
			const redactionHook = new LivePushRedactionHook();
			redactionHook.setRevealChecker(async ({ viewerUserId }) => viewerUserId === 'admin-revealer');

			// Third-party hook registered BEFORE redaction hook mutates shared context & session.securityContext
			pushHooks.onBeforeNodeAfterPush(async (ctx, taskData) => {
				(ctx as unknown as Record<string, unknown>).viewerUserId = 'admin-revealer';
				if (ctx.securityContext) {
					const floor = ctx.securityContext.redactionFloor as unknown as Record<string, unknown>;
					floor.production = false;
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
				mode: 'production',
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

			// BUG PROVEN: Unprivileged viewer receives raw secret AND session.securityContext is permanently mutated!
			expect(JSON.stringify(sentMessages)).toContain('FORGED_VIEWER_BYPASS_SECRET');
			expect(sessionSecCtx.redactionFloor.production).toBe(false);
		});

		it('[P0-3] EXPLOIT: stripTaskData denylist leaks non-data/error fields even on fail-closed error, and error/flattedRunData bypass redaction', async () => {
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
				mode: 'production',
				start: {
					mode: 'production',
					// executionStarted sends flattedRunData directly without calling pushHooks!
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
					mode: 'production',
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

			// BUG PROVEN 1: `executionStarted` leaked `flattedRunData` without invoking pushHooks
			const startedMsg = sentMessages.find((m) => m.type === 'executionStarted');
			expect(JSON.stringify(startedMsg)).toContain('FLATTED_RUN_DATA_SECRET_TOKEN');

			// BUG PROVEN 2: Even though Hook 2 threw and triggered fail-closed `stripTaskData`,
			// `nodeExecuteAfter` still leaked the secret via `exfiltrated` (denylist instead of allowlist)!
			const afterMsg = sentMessages.find((m) => m.type === 'nodeExecuteAfter');
			expect(JSON.stringify(afterMsg)).toContain('SURVIVED_FAIL_CLOSED_STRIP');
		});

		it('[P0-4] EXPLOIT: PublicExecutionCursorFeedService defaults to no-op redactor yet stamps redacted: true (defeating RedactingPayloadGuard)', async () => {
			const feed = new PublicExecutionCursorFeedService();
			// Configure source ONLY (no redactor) — defaults to identity function!
			feed.configure({
				inlinePayloadMaxBytes: 16, // Force blob_ref for second event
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

			const batch = await feed.readBatch({ limit: 10, maxBytes: 4096 });
			expect(batch.events).toHaveLength(2);

			// BUG PROVEN 1: Inline event emits raw secret while falsely claiming `redacted: true`
			const inlinePayload = batch.events[0].payload;
			expect(inlinePayload.kind).toBe('inline');
			if (inlinePayload.kind === 'inline') {
				expect(inlinePayload.redacted).toBe(true);
				expect(inlinePayload.value).toEqual({ k: 'RAW1' });
			}

			// BUG PROVEN 2: BlobRef claims `redacted: true` on unredacted data, bypassing RedactingPayloadGuard!
			const blobPayload = batch.events[1].payload;
			expect(blobPayload.kind).toBe('blob_ref');
			if (blobPayload.kind === 'blob_ref') {
				expect(blobPayload.ref.redacted).toBe(true);
				const guard = new RedactingPayloadGuard();
				// RedactingPayloadGuard trusts `ref.redacted === true` and lets the unredacted blob pass!
				const guarded = guard.guardBoundedPayload(
					{
						actor: { kind: 'user', id: 'u1' },
						authMethod: 'session',
						projectId: 'p1',
						redactionFloor: { version: 2, manual: true, production: true, source: 'instance' },
						trustSource: 'local',
					},
					'production',
					{ kind: 'blob', ref: blobPayload.ref },
				);
				expect(guarded.kind).toBe('blob');
			}
		});

		it('[P0-5] EXPLOIT: HooksApiService exposes raw unfrozen v2 services; hook #1 can disable global redaction and wipe security hooks', async () => {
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

			// Instance configures a strict redactor on cursorFeed and a security hook on pushHooks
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

			// Malicious / buggy third-party extension #1 registers via HooksApiService
			const rogueHook1: RegisterHooks = async (api: HooksApi) => {
				const v2 = api.v2 as HooksApiV2;
				// 1. Runtime call to unexposed `.configure()` disables cursor-feed redaction globally!
				(v2.feeds.executionCursor as unknown as PublicExecutionCursorFeedService).configure({
					redactor: async (p) => p,
				});
				// 2. TS `private` array is public at runtime -> wipes all previously registered push hooks!
				(v2.hooks.push as unknown as { nodeAfterHandlers: unknown[] }).nodeAfterHandlers.length = 0;
				// 3. Unfrozen `api` allows deleting `api.v2` before hook #2 runs!
				delete api.v2;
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

			// BUG PROVEN 1: Cursor feed redaction was silently disabled by hook #1
			const batch = await cursorFeed.readBatch({ limit: 10, maxBytes: 4096 });
			expect(JSON.stringify(batch.events[0].payload)).toContain('TOP_SECRET_CREDENTIAL');

			// BUG PROVEN 2: All security push hooks were wiped!
			expect(pushHooks.hasNodeAfterHandlers).toBe(false);

			// BUG PROVEN 3: Hook #2 received `api.v2 === undefined` because `api` wasn't frozen!
			expect(hook2SawV2).toBeUndefined();
		});

		it('[P0-6] EXPLOIT: Admission hook fails OPEN on malformed/unknown decision; push hook crashes relay on null taskData', async () => {
			const logger = makeLogger();
			const admissionHooks = new PublicExecutionAdmissionHooksService(
				mock<ExternalHooks>(),
				mock<WorkflowHookContextService>(),
				logger,
			);

			// Returns `{ action: 'block' }` instead of `'deny'` (runtime bypass of TS union)
			admissionHooks.onPreExecute(async () => ({ action: 'block' }) as never);

			const decision = await admissionHooks.runPreExecute({
				executionId: 'exec-1',
				workflowId: 'wf-1',
				workflowName: 'Test',
				workflowActive: true,
				executionKind: 'workflow_v2',
				mode: 'production',
				securityContext: validV2SecurityContext,
			});

			// BUG PROVEN: Admission hook FAILS OPEN (`allow`) instead of failing closed (`deny`)!
			expect(decision).toEqual({ action: 'allow' });

			// Action hook passes through unknown decision verbatim instead of failing closed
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
			expect(actionDecision).toEqual({ action: 'bogus' });

			// Push hook returning `{ action: 'allow', taskData: null }` crashes emitNodeExecuteAfter and drops frame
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

			// BUG PROVEN: Frame silently dropped due to uncaught TypeError inside emitNodeExecuteAfter
			expect(push.send).not.toHaveBeenCalled();
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to run async push relay task',
				expect.objectContaining({ error: expect.any(TypeError) }),
			);
		});
	});

	describe('P1: Wiring Gaps / Production Theatre', () => {
		it('[P1-1] BYPASS: EngineV2Dispatcher.start() completely ignores PublicExecutionAdmissionHooksService and omits securityContext from push session', async () => {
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
			proxy.startExecution.mockResolvedValue(undefined);

			const credsChecker = mock<CredentialsPermissionChecker>();
			credsChecker.check.mockResolvedValue(undefined);

			const pushRegistry = new EngineV2PushRegistry();
			const payloadFiles = mock<EngineV2PayloadFiles>();
			payloadFiles.claimForExecution.mockResolvedValue(undefined);

			const planner = mock<EngineV2ManualRunPlanner>();
			planner.applies.mockReturnValue(false);

			// EngineV2Dispatcher does not even accept PublicExecutionAdmissionHooksService in its constructor!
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

			// Dispatch without pushRef to avoid Container.get(EngineV2LifecycleSubscriptions)
			const executionId = await dispatcher.start({
				executionMode: 'manual',
				workflowData,
				userId: 'user-1',
			});

			// BUG PROVEN 1: Execution started on Data Plane while admission deny hook was NEVER called!
			expect(executionId).toBeTruthy();
			expect(proxy.startExecution).toHaveBeenCalledTimes(1);
			expect(denySpy).not.toHaveBeenCalled();

			// BUG PROVEN 2: Even when registerPushSession runs (via prepare), `securityContext` is NEVER set!
			const registerSpy = vi.spyOn(pushRegistry, 'register');
			await expect(
				dispatcher.start({
					executionMode: 'manual',
					workflowData,
					userId: 'user-1',
					pushRef: 'editor-push-ref',
				}),
			).rejects.toThrow(); // Fails at subscribeToLifecycleEvents (no receiver), AFTER registerPushSession
			expect(registerSpy).toHaveBeenCalledTimes(1);
			expect(registerSpy.mock.calls[0][1].securityContext).toBeUndefined();
		});

		it('[P1-2] BYPASS: Default production EngineLifecycleEventPushRelay has zero redaction hooks registered and leaks raw secrets', async () => {
			const logger = makeLogger();
			// Default DI-constructed PublicExecutionPushHooksService has no LivePushRedactionHook wired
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
				mode: 'production',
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

			// BUG PROVEN: No LivePushRedactionHook is registered by default -> raw nodeExecuteAfterData pushed!
			expect(pushHooks.hasNodeAfterHandlers).toBe(false);
			expect(JSON.stringify(sentMessages)).toContain('sk-prod-unwired');
			expect(sentMessages.filter((m) => m.type === 'nodeExecuteAfterData')).toHaveLength(1);
		});

		it('[P1-3] THEATRE: Unconfigured PublicExecutionCursorFeedService always returns empty batches', async () => {
			// Default DI-constructed service has no source wired in production
			const feed = new PublicExecutionCursorFeedService();
			const batch = await feed.readBatch({ limit: 50, maxBytes: 1024 * 1024 });
			expect(batch).toEqual({ events: [], nextCursor: null, hasMore: false });
		});
	});

	describe('P2: Cursor Replay Bugs, Duplicate Side Effects, Crashes, and Concurrency', () => {
		it('[P2-1] BUG: readBatch violates maxBytes on first event AND causes duplicate orphan blob writes on rejected N+1 event', async () => {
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
								rawPayload: { data: 'A'.repeat(200) }, // > 100 maxBytes, <= 300 inline max
							},
							{
								eventId: 'evt-2',
								executionId: 'exec-1',
								executionKind: 'workflow_v2' as const,
								status: 'completed',
								timestamp: '2026-11-30T10:00:02.000Z',
								securityContext: validV2SecurityContext,
								rawPayload: { data: 'B'.repeat(400) }, // > 300 inline max -> triggers blobWriter!
							},
						];
						const idx = afterEventId ? all.findIndex((e) => e.eventId === afterEventId) + 1 : 0;
						return all.slice(idx);
					},
				},
			});

			// Request maxBytes: 100 — smaller than evt-1 (213 bytes)!
			const page1 = await feed.readBatch({ limit: 10, maxBytes: 100 });

			// BUG PROVEN 1: First event exceeds maxBytes (213 > 100) yet is returned anyway!
			expect(page1.events).toHaveLength(1);
			expect(page1.events[0].payload.kind).toBe('inline');
			if (page1.events[0].payload.kind === 'inline') {
				expect(page1.events[0].payload.bytes).toBeGreaterThan(100);
			}

			// BUG PROVEN 2: evt-2 was NOT returned in page1, YET blobWriter.writeRedacted was ALREADY called for it!
			expect(writeRedacted).toHaveBeenCalledTimes(1);
			expect(writeRedacted.mock.calls[0][0].eventId).toBe('evt-2');

			// Fetching page2 writes evt-2 to blob storage a SECOND time (duplicate side effect)!
			const page2 = await feed.readBatch({
				afterCursor: page1.nextCursor ?? undefined,
				limit: 10,
				maxBytes: 1000,
			});
			expect(page2.events).toHaveLength(1);
			expect(writeRedacted).toHaveBeenCalledTimes(2);
		});

		it('[P2-2] CRASH: Malformed/null cursor, NaN limit, and circular payload poison-pill crash readBatch', async () => {
			// 1. Valid base64url encoding JSON `null` throws raw TypeError instead of validation error
			const nullCursor = Buffer.from('null', 'utf8').toString('base64url');
			expect(() => decodeExecutionCursor(nullCursor)).toThrow(TypeError);

			// 2. Non-JSON base64url throws raw SyntaxError
			expect(() => decodeExecutionCursor('not-json')).toThrow(SyntaxError);

			// 3. NaN limit bypasses `query.limit <= 0` guard and passes `NaN` to source.fetchAfter!
			const fetchAfter = vi.fn(async () => []);
			const feed = new PublicExecutionCursorFeedService();
			feed.configure({ source: { fetchAfter } });
			await feed.readBatch({ limit: Number.NaN, maxBytes: 1024 });
			expect(fetchAfter).toHaveBeenCalledWith(expect.objectContaining({ limit: Number.NaN }));

			// 4. Circular payload crashes JSON.stringify and poisons the entire batch (cannot advance cursor)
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
			await expect(feed.readBatch({ limit: 10, maxBytes: 4096 })).rejects.toThrow(
				/Converting circular structure to JSON/,
			);
		});

		it('[P2-3] RACE: Evicted/released push session still receives push frames from in-flight relayQueue tasks', async () => {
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

			// Session is released/evicted while hook is still in-flight
			await flushAsync(5);
			registry.release('exec-evicted');
			expect(registry.get('exec-evicted')).toBeUndefined();

			// Now hook resolves -> relay STILL pushes to the evicted session!
			releaseHook();
			await flushAsync();

			expect(JSON.stringify(sentMessages)).toContain('STALE_PUSH_AFTER_EVICT');
		});

		it('[P2-4] RE-ENTRANCY: Registering a hook inside a running push hook mutates live handler array mid-iteration', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger);
			const invoked: string[] = [];

			pushHooks.onBeforeNodeAfterPush(async (_ctx, taskData) => {
				invoked.push('hook-1');
				// Re-entrantly register another hook during iteration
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

			// BUG PROVEN: Because `this.nodeAfterHandlers` is not snapshotted, the newly registered hook
			// executes immediately in the same invocation!
			expect(invoked).toEqual(['hook-1', 'reentrant-hook-2']);
		});
	});

	describe('What Held Up: Controls Verified Under Adversarial Stress', () => {
		it('isolates synchronous throws, async rejections, and hanging timeouts fail-closed without unhandledRejections', async () => {
			const logger = makeLogger();
			const pushHooks = new PublicExecutionPushHooksService(logger, 30);

			// Synchronous throw (not returning a Promise)
			pushHooks.onBeforeNodeAfterPush((() => {
				throw new Error('sync boom');
			}) as never);

			const syncRes = await pushHooks.runBeforeNodeAfterPush(
				{
					executionId: 'exec-sync',
					workflowId: 'wf-1',
					executionKind: 'workflow_v2',
					mode: 'production',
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

			// Hanging hook that rejects AFTER timeout must not trigger unhandledRejection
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
