import type { Logger } from '@n8n/backend-common';
import type { PushMessage } from '@n8n/api-types';
import type { LifecycleEvent } from '@n8n/engine';
import type { HooksApi, RegisterHooks } from '@n8n/hooks-api';
import type { InstanceSettings } from 'n8n-core';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { ExternalHooks } from '@/external-hooks';
import { HooksApiService } from '@/hooks-api/hooks-api.service';
import type { PublicHttpService } from '@/hooks-api/v1/public-http.service';
import type { PublicOwnershipService } from '@/hooks-api/v1/public-ownership.service';
import type { PublicWorkflowHooksService } from '@/hooks-api/v1/public-workflow-hooks.service';
import type { PublicWorkflowsService } from '@/hooks-api/v1/public-workflows.service';
import { EngineLifecycleEventPushRelay } from '@/modules/engine-v2/lifecycle-events/engine-lifecycle-event-push-relay';
import type { Push } from '@/push';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';

import { requireCapability, tryLoadModule } from './showcase-helpers';

describe('Track 1 — Hooks SDK (Before/After Architectural Showcase)', () => {
	it('redacts unprivileged live-push node data via ExecutionPushHooksV2 + LivePushRedactionHook (CET-295)', async () => {
		const pushHooksMod = await tryLoadModule<{
			PublicExecutionPushHooksService: new (
				logger: Logger,
			) => {
				onBeforeNodeAfterPush: (
					handler: (
						ctx: Record<string, unknown>,
						taskData: Record<string, unknown>,
					) => Promise<Record<string, unknown>>,
				) => void;
			};
		}>('@/hooks-api/v2/public-execution-push-hooks.service');

		const liveRedactionMod = await tryLoadModule<{
			LivePushRedactionHook: new () => {
				setRevealChecker: (checker: (params: { viewerUserId: string }) => Promise<boolean>) => void;
				onBeforeNodeAfterPush: (
					ctx: Record<string, unknown>,
					payload: { nodeName: string; executionId: string; data: Record<string, unknown> },
				) => Promise<{ nodeName: string; executionId: string; data: Record<string, unknown> }>;
			};
		}>('@/modules/redaction/live-push-redaction-hook');

		const registry = new EngineV2PushRegistry();
		const sentMessages: PushMessage[] = [];
		const push = mock<Push>();
		push.send.mockImplementation((msg: PushMessage) => {
			sentMessages.push(msg);
		});
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);

		// Register an Engine v2 live push session for an unprivileged viewer (no `execution:reveal`)
		registry.register('exec-redaction-1', {
			pushRef: 'push-ref-1',
			userId: 'viewer-without-reveal',
			workflowId: 'wf-secret-1',
			...(pushHooksMod
				? {
						mode: 'production',
						securityContext: {
							actor: { kind: 'user', id: 'owner-1' },
							authMethod: 'session',
							projectId: 'proj-1',
							redactionFloor: { manual: false, production: true },
							trustSource: 'local',
						},
					}
				: {}),
		} as Parameters<EngineV2PushRegistry['register']>[1]);

		let relay: EngineLifecycleEventPushRelay;
		if (pushHooksMod && liveRedactionMod) {
			const pushHooks = new pushHooksMod.PublicExecutionPushHooksService(logger);
			const redactionHook = new liveRedactionMod.LivePushRedactionHook();
			redactionHook.setRevealChecker(async ({ viewerUserId }) => viewerUserId === 'admin-revealer');

			pushHooks.onBeforeNodeAfterPush(async (ctx, taskData) => {
				const filtered = await redactionHook.onBeforeNodeAfterPush(ctx, {
					nodeName: String(ctx.nodeName),
					executionId: String(ctx.executionId),
					data: taskData,
				});
				if (filtered.data.redacted === true) {
					return { action: 'redact', taskData: filtered.data, sendDataFrame: false };
				}
				return { action: 'allow', taskData: filtered.data };
			});

			relay = new (
				EngineLifecycleEventPushRelay as unknown as new (
					r: EngineV2PushRegistry,
					p: Push,
					l: Logger,
					h: unknown,
				) => EngineLifecycleEventPushRelay
			)(registry, push, logger, pushHooks);
		} else {
			// Baseline c2a0add9a: EngineLifecycleEventPushRelay has no push-hook redaction seam
			relay = new (
				EngineLifecycleEventPushRelay as unknown as new (
					r: EngineV2PushRegistry,
					p: Push,
					l: Logger,
				) => EngineLifecycleEventPushRelay
			)(registry, push, logger);
		}

		const events: LifecycleEvent[] = [
			{
				type: 'execution:started',
				executionId: 'exec-redaction-1',
				workflowId: 'wf-secret-1',
				mode: 'production',
				hostMode: 'production',
				at: '2026-11-30T10:00:00.000Z',
			},
			{
				type: 'step:started',
				executionId: 'exec-redaction-1',
				stepId: 'step-1',
				nodeId: 'node-secret',
				nodeName: 'Fetch Customer PII',
				iteration: 0,
				at: '2026-11-30T10:00:01.000Z',
			},
			{
				type: 'step:completed',
				executionId: 'exec-redaction-1',
				stepId: 'step-1',
				nodeId: 'node-secret',
				nodeName: 'Fetch Customer PII',
				iteration: 0,
				outputs: [[{ json: { apiKey: 'sk-live-secret-999', ssn: '123-45-6789' } }]],
				at: '2026-11-30T10:00:02.000Z',
			},
		];

		relay.relay(events);
		// Flush async push hook queue if present
		await new Promise((resolve) => setTimeout(resolve, 25));

		const serializedAll = JSON.stringify(sentMessages);
		expect(
			serializedAll,
			'DEFECT (Baseline): EngineLifecycleEventPushRelay leaked unredacted node output secrets to an unprivileged viewer lacking execution:reveal',
		).not.toContain('sk-live-secret-999');

		const dataFrames = sentMessages.filter((m) => m.type === 'nodeExecuteAfterData');
		expect(
			dataFrames,
			'DEFECT (Baseline): nodeExecuteAfterData frame was pushed raw without fail-closed redaction suppression',
		).toHaveLength(0);
	});

	it('preserves frozen HooksApi.v1 while exposing additive HooksApi.v2 extension seam', async () => {
		const admissionMod = await tryLoadModule<{
			PublicExecutionAdmissionHooksService: new (logger: Logger) => unknown;
		}>('@/hooks-api/v2/public-execution-admission-hooks.service');
		const pushMod = await tryLoadModule<{
			PublicExecutionPushHooksService: new (logger: Logger) => unknown;
		}>('@/hooks-api/v2/public-execution-push-hooks.service');
		const actionMod = await tryLoadModule<{
			PublicExecutionActionHooksService: new (logger: Logger) => unknown;
		}>('@/hooks-api/v2/public-execution-action-hooks.service');
		const cursorMod = await tryLoadModule<{
			PublicExecutionCursorFeedService: new () => unknown;
		}>('@/hooks-api/v2/public-execution-cursor-feed.service');

		const logger = mock<Logger>();
		const ownership = mock<PublicOwnershipService>({ version: 1 });
		const workflows = mock<PublicWorkflowsService>({ version: 1 });
		const workflowHooks = mock<PublicWorkflowHooksService>({ version: 1 });
		const http = mock<PublicHttpService>({ version: 1 });

		const capturedApis: Array<HooksApi & { v2?: Record<string, unknown> }> = [];
		const registerFn: RegisterHooks = async (api) => {
			capturedApis.push(api as HooksApi & { v2?: Record<string, unknown> });
		};

		const service =
			admissionMod && pushMod && actionMod && cursorMod
				? new (HooksApiService as unknown as new (...args: unknown[]) => HooksApiService)(
						logger,
						mock<ExternalHooks>({ registerFunctions: [registerFn] }),
						mock<InstanceSettings>({ instanceType: 'main' }),
						ownership,
						workflows,
						workflowHooks,
						http,
						new admissionMod.PublicExecutionAdmissionHooksService(logger),
						new pushMod.PublicExecutionPushHooksService(logger),
						new actionMod.PublicExecutionActionHooksService(logger),
						new cursorMod.PublicExecutionCursorFeedService(),
					)
				: new (HooksApiService as unknown as new (...args: unknown[]) => HooksApiService)(
						logger,
						mock<ExternalHooks>({ registerFunctions: [registerFn] }),
						mock<InstanceSettings>({ instanceType: 'main' }),
						ownership,
						workflows,
						workflowHooks,
						http,
					);

		await service.register();

		expect(capturedApis).toHaveLength(1);
		expect(capturedApis[0].v1?.version).toBe(1);
		expect(
			capturedApis[0].v2,
			'DEFECT (Baseline): HooksApiService only exposes frozen v1 and has no additive v2 extension seam',
		).toBeDefined();
		expect(capturedApis[0].v2?.version).toBe(2);
		expect(capturedApis[0].v2?.hooks).toBeDefined();
		expect(capturedApis[0].v2?.feeds).toBeDefined();
	});

	it('delivers durable redacted cursor-pull events surviving Control Plane outages without loss', async () => {
		const cursorMod = await tryLoadModule<{
			PublicExecutionCursorFeedService: new () => {
				configure: (opts: {
					source: {
						fetchAfter: (params: {
							afterTimestamp?: string;
							afterEventId?: string;
							limit: number;
						}) => Promise<readonly Record<string, unknown>[]>;
					};
					redactor: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
					inlinePayloadMaxBytes?: number;
				}) => void;
				readBatch: (query: {
					afterCursor?: string;
					limit: number;
					maxBytes: number;
				}) => Promise<{
					events: Array<{
						eventId: string;
						cursor: string;
						payload: { kind: string; value?: Record<string, unknown>; ref?: { redacted: boolean } };
					}>;
					nextCursor: string | null;
					hasMore: boolean;
				}>;
			};
		}>('@/hooks-api/v2/public-execution-cursor-feed.service');

		const { PublicExecutionCursorFeedService } = requireCapability(
			cursorMod,
			'DEFECT (Baseline): No durable ExecutionCursorFeedV2 exists; lossy push drops events during Control Plane unavailability',
		);

		const persistedEvents = [
			{
				eventId: 'evt-001',
				executionId: 'exec-cp-outage',
				executionKind: 'workflow_v2',
				status: 'running',
				timestamp: '2026-11-30T10:00:01.000Z',
				securityContext: {
					actor: { kind: 'user', id: 'user-1' },
					authMethod: 'session',
					projectId: 'proj-1',
					redactionFloor: { manual: false, production: true },
					trustSource: 'local',
				},
				rawPayload: { token: 'SECRET_TOKEN_ABC', step: 'fetch' },
			},
			{
				eventId: 'evt-002',
				executionId: 'exec-cp-outage',
				executionKind: 'agent_run',
				status: 'completed',
				timestamp: '2026-11-30T10:00:02.000Z',
				securityContext: {
					actor: { kind: 'user', id: 'user-1' },
					authMethod: 'session',
					projectId: 'proj-1',
					redactionFloor: { manual: false, production: true },
					trustSource: 'local',
				},
				rawPayload: { token: 'SECRET_TOKEN_XYZ', summary: 'x'.repeat(512) },
			},
		];

		const feed = new PublicExecutionCursorFeedService();
		feed.configure({
			inlinePayloadMaxBytes: 128,
			source: {
				fetchAfter: async ({ afterEventId, limit }) => {
					const startIdx = afterEventId
						? persistedEvents.findIndex((e) => e.eventId === afterEventId) + 1
						: 0;
					return persistedEvents.slice(startIdx, startIdx + limit);
				},
			},
			redactor: async (payload) => {
				const copy = { ...payload };
				if ('token' in copy) copy.token = '[REDACTED]';
				return copy;
			},
			blobWriter: {
				writeRedacted: async ({
					eventId,
					bytes,
					contentType,
					sha256,
				}: {
					eventId: string;
					bytes: Uint8Array;
					contentType: string;
					sha256: string;
				}) => ({
					uri: `blob://showcase/${eventId}`,
					sha256,
					bytes: bytes.byteLength,
					contentType,
					expiresAt: new Date(Date.now() + 60_000).toISOString(),
					redacted: true,
				}),
			},
		} as Parameters<typeof feed.configure>[0]);

		const page1 = await feed.readBatch({ limit: 1, maxBytes: 4096 });
		expect(page1.events).toHaveLength(1);
		expect(page1.events[0].eventId).toBe('evt-001');
		expect(page1.hasMore).toBe(true);
		expect(JSON.stringify(page1.events[0].payload)).not.toContain('SECRET_TOKEN_ABC');

		const page2 = await feed.readBatch({
			afterCursor: page1.nextCursor ?? undefined,
			limit: 5,
			maxBytes: 4096,
		});
		expect(page2.events).toHaveLength(1);
		expect(page2.events[0].eventId).toBe('evt-002');
		expect(page2.hasMore).toBe(false);
		expect(page2.events[0].payload.kind).toBe('blob_ref');
		expect(page2.events[0].payload.ref?.redacted).toBe(true);
	});
});
