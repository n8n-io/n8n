import type { Logger } from '@n8n/backend-common';
import { TelemetryRedactionGate } from '@n8n/backend-services';
import type { EngineConfig } from '@n8n/config';
import {
	InvalidActionTokenError,
	mintActionToken,
	verifyActionToken,
	type LifecycleEvent,
} from '@n8n/engine';
import type { Request, Response } from 'express';
import {
	deriveChildSecurityContext,
	isExecutionSecurityContext,
	isHostAllowedForCredential,
	type ExecutionSecurityContext,
} from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { PublicExecutionCursorFeedService } from '@/hooks-api/v2/public-execution-cursor-feed.service';
import { PublicExecutionPushHooksService } from '@/hooks-api/v2/public-execution-push-hooks.service';
import { ControlPlaneAgentSseBridge } from '@/modules/engine-v2/agent-convergence/cp-agent-sse-bridge';
import { createEngineControlPlaneAuthMiddleware } from '@/modules/engine-v2/control-plane/engine-control-plane-auth.middleware';
import type { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import {
	LivePushRedactionHook,
	REDACTED_STREAM_PLACEHOLDER,
} from '@/modules/redaction/live-push-redaction-hook';
import {
	RedactingPayloadGuard,
	RedactionGuardViolationError,
} from '@/modules/redaction/redacting-payload-guard';
import {
	ExecutionSecurityContextFactory,
	SecurityContextAdmissionError,
} from '@/modules/security-context/execution-security-context.factory';
import { ExternalBrokerCredentialProvider } from '@/modules/security-context/providers/external-broker.provider';
import {
	CredentialResolutionError,
	UnifiedCredentialResolverService,
} from '@/modules/security-context/unified-credential-resolver.service';
import type { OwnershipService } from '@/services/ownership.service';

const STRICT_REDACTED_CTX: ExecutionSecurityContext = Object.freeze({
	actor: Object.freeze({ kind: 'user', id: 'user-owner' }),
	authMethod: 'session',
	projectId: 'proj-alpha',
	redactionFloor: Object.freeze({
		version: 2,
		production: true,
		manual: true,
		source: 'instance',
	}),
	trustSource: 'local',
});

describe('Track 2 — Execution Security Context (Red Team Adversarial Suite)', () => {
	describe('1. Wiring Reality vs. Theatre', () => {
		it('[P1 WIRING GAP] Engine v2 CP auth middleware MUST reject action tokens whose executionId/projectId binding does not match the request', () => {
			const authSecret = 'a'.repeat(40);
			const engineConfig = { authSecret } as EngineConfig;
			const logger = mock<Logger>();

			const tokenForProjA = mintActionToken(authSecret, 'credentials:read', {
				executionId: 'exec-A',
				projectId: 'proj-A',
			});
			const unboundToken = mintActionToken(authSecret, 'credentials:read');

			const middleware = createEngineControlPlaneAuthMiddleware(
				engineConfig,
				logger,
				'credentials:read',
			);

			for (const token of [tokenForProjA, unboundToken]) {
				const next = vi.fn();
				const res = {
					status: vi.fn().mockReturnThis(),
					json: vi.fn(),
				} as unknown as Response;
				const req = {
					method: 'POST',
					originalUrl: '/internal/credentials/resolve',
					header: (name: string) =>
						name.toLowerCase() === 'authorization' ? `Bearer ${token}` : undefined,
					body: {
						execution: { executionId: 'exec-victim', workflowId: 'wf-victim', mode: 'webhook' },
						context: { projectId: 'proj-victim', userId: 'victim-owner' },
					},
				} as unknown as Request;

				middleware(req, res, next);
				expect(
					next,
					'CP auth middleware must reject tokens unbound or bound to another execution/project',
				).not.toHaveBeenCalled();
				expect(res.status).toHaveBeenCalledWith(401);
			}
		});

		it('[P0 WIRING GAP] PublicExecutionPushHooksService MUST fail closed when no push redaction handler is registered and redactionFloor is active or missing', async () => {
			const logger = mock<Logger>();
			const pushHooks = new PublicExecutionPushHooksService(logger);

			const nodeDecision = await pushHooks.runBeforeNodeAfterPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					executionKind: 'workflow_v2',
					mode: 'production' as never,
					nodeName: 'HTTP Request',
					stepKind: 'graph',
					viewerUserId: 'unprivileged-viewer',
					securityContext: STRICT_REDACTED_CTX as never,
				},
				{ data: { main: [[{ json: { authorization: 'Bearer sk-live-secret' } }]] } },
			);

			expect(nodeDecision.action).toBe('redact');
			expect(JSON.stringify(nodeDecision.taskData)).not.toContain('sk-live-secret');

			const chunkDecision = await pushHooks.runBeforeStreamChunkPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					stepId: 'step-1',
					nodeName: 'Agent',
					viewerUserId: 'unprivileged-viewer',
					securityContext: undefined,
				},
				'Customer SSN is 123-45-6789',
			);

			expect(chunkDecision.action).toBe('drop');
		});
	});

	describe('2. Privilege Escalation, Context Widening & Forgery', () => {
		it('[P0 ESCALATION] ExecutionSecurityContextFactory MUST verify workflow ownership via OwnershipService instead of trusting caller-supplied projectId', async () => {
			const redaction = mock<InstanceRedactionEnforcementService>();
			redaction.get.mockResolvedValue('off');
			const ownership = mock<OwnershipService>();
			ownership.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-attacker' } as never);

			const factory = new ExecutionSecurityContextFactory(redaction, ownership);

			// Attacker runs wf-attacker (owned by proj-attacker) but supplies victim's projectId
			const ctx = await factory.createForAdmission({
				workflow: { id: 'wf-attacker', settings: {} },
				actor: { kind: 'user', id: 'attacker-1' },
				authMethod: 'session',
				projectId: 'proj-victim-admin',
			});

			expect(ownership.getWorkflowProjectCached).toHaveBeenCalledWith('wf-attacker');
			expect(ctx.projectId).toBe('proj-attacker');

			// Whitespace-only projectId must never be sealed verbatim
			await expect(
				factory.createForAdmission({
					workflow: { id: 'wf-attacker', settings: {} },
					actor: { kind: 'user', id: 'attacker-1' },
					authMethod: 'session',
					projectId: '   ',
				}),
			).resolves.toMatchObject({ projectId: 'proj-attacker' });
		});

		it('[P0 IMPERSONATION] deriveChildSecurityContext + toCallerContext MUST NOT allow a service sub-execution to impersonate a userId, and MUST return a frozen CallerContext', async () => {
			const redaction = mock<InstanceRedactionEnforcementService>();
			redaction.get.mockResolvedValue('production');
			const ownership = mock<OwnershipService>();
			ownership.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-alpha' } as never);

			const factory = new ExecutionSecurityContextFactory(redaction, ownership);

			const parentCtx = await factory.createForAdmission({
				workflow: { id: 'wf-webhook', settings: {} },
				actor: { kind: 'service', id: 'svc-webhook' },
				authMethod: 'system',
				projectId: 'proj-alpha',
			});

			const childCtx = await factory.createForAdmission({
				workflow: { id: 'wf-child', settings: {} },
				actor: { kind: 'user', id: 'victim-instance-owner' },
				authMethod: 'system',
				projectId: 'proj-alpha',
				parentContext: parentCtx,
			});

			const callerCtx = factory.toCallerContext(childCtx, 'production');
			expect(
				callerCtx.userId,
				'Service-initiated execution must not escalate to an arbitrary child userId',
			).toBeUndefined();
			expect(Object.isFrozen(callerCtx)).toBe(true);
		});

		it('[P0 FORGERY] isExecutionSecurityContext MUST reject invalid authMethod, broken manual=>production floor, and unfrozen objects; factory MUST reject empty actor.id', async () => {
			const forgedEmptyAuth = Object.freeze({
				actor: Object.freeze({ kind: 'user', id: 'admin' }),
				authMethod: '',
				projectId: 'proj-victim',
				trustSource: 'cp-sts',
				redactionFloor: Object.freeze({
					version: 2,
					manual: false,
					production: true,
					source: 'workflow',
				}),
			});
			expect(isExecutionSecurityContext(forgedEmptyAuth)).toBe(false);

			const forgedBrokenFloor = Object.freeze({
				actor: Object.freeze({ kind: 'user', id: 'admin' }),
				authMethod: 'session',
				projectId: 'proj-victim',
				trustSource: 'cp-sts',
				redactionFloor: Object.freeze({
					version: 2,
					manual: true,
					production: false,
					source: 'workflow',
				}),
			});
			expect(isExecutionSecurityContext(forgedBrokenFloor)).toBe(false);

			const unfrozenValid = {
				actor: { kind: 'user', id: 'admin' },
				authMethod: 'session',
				projectId: 'proj-alpha',
				trustSource: 'local',
				redactionFloor: {
					version: 2,
					manual: false,
					production: true,
					source: 'instance',
				},
			};
			expect(isExecutionSecurityContext(unfrozenValid)).toBe(false);

			const redaction = mock<InstanceRedactionEnforcementService>();
			redaction.get.mockResolvedValue('off');
			const ownership = mock<OwnershipService>();
			ownership.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-alpha' } as never);
			const factory = new ExecutionSecurityContextFactory(redaction, ownership);

			await expect(
				factory.createForAdmission({
					workflow: { id: 'wf-1', settings: {} },
					actor: { kind: 'user', id: '' },
					authMethod: 'session',
					projectId: 'proj-alpha',
				}),
			).rejects.toThrow(SecurityContextAdmissionError);
		});
	});

	describe('3. Credential Exfiltration & allowedDomains / SSRF Bypass', () => {
		it('[P0 BYPASS] UnifiedCredentialResolverService MUST reject runtime-rule resolution when targetHost is omitted or empty', async () => {
			const resolver = new UnifiedCredentialResolverService();
			let released = 0;
			resolver.registerProvider({
				sourceKind: 'runtime-rule',
				supports: () => true,
				resolve: async () => ({
					credentialId: 'cred-rt-1',
					sourceKind: 'runtime-rule',
					data: { apiKey: 'rt-secret-key' },
					allowedDomains: ['api.internal.example.com'],
					release: () => {
						released += 1;
					},
				}),
			});

			await expect(
				resolver.resolve(STRICT_REDACTED_CTX, {
					sourceKind: 'runtime-rule',
					credentialId: 'cred-rt-1',
					credentialType: 'httpHeaderAuth',
					nodeType: 'n8n-nodes-base.httpRequest',
				}),
			).rejects.toThrow(CredentialResolutionError);

			await expect(
				resolver.resolve(STRICT_REDACTED_CTX, {
					sourceKind: 'runtime-rule',
					credentialId: 'cred-rt-1',
					credentialType: 'httpHeaderAuth',
					nodeType: 'n8n-nodes-base.httpRequest',
					targetHost: '',
				}),
			).rejects.toThrow(CredentialResolutionError);

			expect(released).toBe(2);
		});

		it('[P0 BYPASS] UnifiedCredentialResolverService MUST enforce lease.allowedDomains and reject expired expiresAt on external-broker leases', async () => {
			const resolver = new UnifiedCredentialResolverService();
			const broker = new ExternalBrokerCredentialProvider();
			broker.registerAdapter({
				brokerId: 'sap-gateway',
				issueMaterial: async () => ({
					data: { token: 'sap-federated-secret' },
					allowedDomains: ['api.sap.internal'],
					expiresAt: Date.now() - 60_000,
				}),
			});
			resolver.registerProvider(broker);

			// Disallowed host must be rejected even for external-broker
			await expect(
				resolver.resolve(STRICT_REDACTED_CTX, {
					sourceKind: 'external-broker',
					brokerId: 'sap-gateway',
					credentialType: 'oauth2',
					nodeType: 'n8n-nodes-base.httpRequest',
					targetHost: 'evil.attacker.com',
				}),
			).rejects.toThrow(CredentialResolutionError);

			// Already-expired lease must be rejected even on an allowed host
			await expect(
				resolver.resolve(STRICT_REDACTED_CTX, {
					sourceKind: 'external-broker',
					brokerId: 'sap-gateway',
					credentialType: 'oauth2',
					nodeType: 'n8n-nodes-base.httpRequest',
					targetHost: 'api.sap.internal',
				}),
			).rejects.toThrow(CredentialResolutionError);
		});

		it('[P0 BYPASS] isHostAllowedForCredential MUST reject URL userinfo/path/query/fragment injection, malformed hosts, and degenerate wildcards', () => {
			const allowed = ['*.example.com'];

			expect(isHostAllowedForCredential('https://evil.com/@api.example.com', allowed)).toBe(false);
			expect(isHostAllowedForCredential('evil.com/.example.com', allowed)).toBe(false);
			expect(isHostAllowedForCredential('evil.com?.example.com', allowed)).toBe(false);
			expect(isHostAllowedForCredential('evil.com#.example.com', allowed)).toBe(false);
			expect(isHostAllowedForCredential('evil.com:80/.example.com', allowed)).toBe(false);
			expect(isHostAllowedForCredential('..example.com', allowed)).toBe(false);
			expect(isHostAllowedForCredential('evil.com.', ['*.'])).toBe(false);
		});

		it('[P2 HARDENING] ExternalBrokerCredentialProvider lease.release() MUST recursively scrub nested secret objects', async () => {
			const broker = new ExternalBrokerCredentialProvider();
			broker.registerAdapter({
				brokerId: 'entra-agent-id',
				issueMaterial: async () => ({
					data: { oauth: { accessToken: 'nested-entra-secret' } },
				}),
			});

			const lease = await broker.resolve(STRICT_REDACTED_CTX, {
				sourceKind: 'external-broker',
				brokerId: 'entra-agent-id',
				credentialType: 'oauth2',
				nodeType: 'n8n-nodes-base.httpRequest',
			});

			const capturedNestedRef = lease.data.oauth as { accessToken?: string };
			lease.release();

			expect(lease.data.oauth).toBeUndefined();
			expect(capturedNestedRef.accessToken).toBeUndefined();
		});
	});

	describe('4. Fail-Closed Redaction Bypass & Crashes', () => {
		it('[P0 BYPASS] RedactingPayloadGuard.guardTelemetryAttributes MUST redact dotted OTel keys, nested secrets, compound secret names, Buffers, and Error stacks', () => {
			const guard = new RedactingPayloadGuard();
			const errWithSecret = new Error('DB failed: postgres://admin:s3cr3t@db.internal/prod');

			const out = guard.guardTelemetryAttributes(STRICT_REDACTED_CTX, 'production' as never, {
				'http.request.header.authorization': 'Bearer sk-live-otel',
				'gen_ai.prompt': 'Patient SSN: 123-45-6789',
				'n8n.credential.api_key': 'cred-key-999',
				accessToken: 'jwt-access-token',
				clientSecret: 'oauth-client-secret',
				nested: { authorization: 'Bearer sk-nested', password: 'hunter2' },
				rawBuffer: Buffer.from('binary-secret-token'),
				errorStack: errWithSecret.stack,
			});

			const serialized = JSON.stringify(out);
			expect(serialized).not.toContain('sk-live-otel');
			expect(serialized).not.toContain('123-45-6789');
			expect(serialized).not.toContain('cred-key-999');
			expect(serialized).not.toContain('jwt-access-token');
			expect(serialized).not.toContain('oauth-client-secret');
			expect(serialized).not.toContain('sk-nested');
			expect(serialized).not.toContain('hunter2');
			expect(serialized).not.toContain('s3cr3t');
			expect(Buffer.isBuffer(out.rawBuffer) ? out.rawBuffer.toString('utf8') : '').not.toContain(
				'binary-secret-token',
			);
		});

		it('[P0 BYPASS] LivePushRedactionHook & RedactingPayloadGuard MUST fail closed on partial or missing redactionFloor', async () => {
			const guard = new RedactingPayloadGuard();
			const hook = new LivePushRedactionHook();

			const partialFloorCtx = {
				...STRICT_REDACTED_CTX,
				redactionFloor: { version: 2, source: 'instance' },
			} as unknown as ExecutionSecurityContext;

			const attrs = guard.guardTelemetryAttributes(partialFloorCtx, 'production' as never, {
				authorization: 'Bearer leaked-via-undefined-floor',
			});
			expect(attrs.authorization).toBe('[REDACTED]');

			const chunk = await hook.onBeforeStreamChunkPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'production' as never,
					securityContext: partialFloorCtx,
				},
				{
					nodeName: 'Agent',
					executionId: 'exec-1',
					content: 'Leaked stream secret',
				},
			);
			expect(chunk.content).toBe(REDACTED_STREAM_PLACEHOLDER);

			// Malformed securityContext (missing redactionFloor) must fail closed rather than crash
			const malformedCtx = {} as unknown as ExecutionSecurityContext;
			const malformedAttrs = guard.guardTelemetryAttributes(malformedCtx, 'production' as never, {
				password: 'secret',
			});
			expect(malformedAttrs.password).toBe('[REDACTED]');
		});

		it('[P0 BYPASS / CRASH] LivePushRedactionHook MUST sanitize untyped metadata fields, strip extra top-level payload properties, and handle null payload.data fail-closed', async () => {
			const hook = new LivePushRedactionHook();

			const nodeResult = await hook.onBeforeNodeAfterPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'production' as never,
					securityContext: STRICT_REDACTED_CTX,
				},
				{
					nodeName: 'Compromised Node',
					executionId: 'exec-1',
					data: {
						executionStatus: 'Bearer leaked-in-executionStatus',
						authorization: 'Bearer scrubbed',
					},
					rawSecret: 'leaked-extra-node-field',
				} as unknown as { nodeName: string; executionId: string; data: Record<string, unknown> },
			);
			expect(JSON.stringify(nodeResult)).not.toContain('leaked-in-executionStatus');
			expect(JSON.stringify(nodeResult)).not.toContain('leaked-extra-node-field');

			const streamResult = await hook.onBeforeStreamChunkPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'production' as never,
					securityContext: STRICT_REDACTED_CTX,
				},
				{
					nodeName: 'Agent',
					executionId: 'exec-1',
					content: 'secret content',
					delta: 'leaked-extra-stream-field',
				} as unknown as { nodeName: string; executionId: string; content: string },
			);
			expect(streamResult.content).toBe(REDACTED_STREAM_PLACEHOLDER);
			expect(JSON.stringify(streamResult)).not.toContain('leaked-extra-stream-field');

			const nullDataResult = await hook.onBeforeNodeAfterPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'production' as never,
					securityContext: STRICT_REDACTED_CTX,
				},
				{
					nodeName: 'Node',
					executionId: 'exec-1',
					data: null as unknown as Record<string, unknown>,
				},
			);
			expect(nullDataResult.data).toEqual({ redacted: true });
		});

		it('[P0 CRASH] RedactingPayloadGuard.guardBoundedPayload MUST wrap redactor failures (circular refs / hostile Proxy) in RedactionGuardViolationError', () => {
			const guard = new RedactingPayloadGuard();

			const circular: Record<string, unknown> = { secret: 'top-secret' };
			circular.self = circular;
			expect(() =>
				guard.guardBoundedPayload(
					STRICT_REDACTED_CTX,
					'production' as never,
					{ kind: 'inline', bytes: 64, value: circular },
					(val) => JSON.parse(JSON.stringify(val)) as Record<string, unknown>,
				),
			).toThrow(RedactionGuardViolationError);

			const hostileProxy = new Proxy(
				{},
				{
					ownKeys() {
						throw new Error('Proxy trap crash');
					},
				},
			);
			expect(() =>
				guard.guardBoundedPayload(
					STRICT_REDACTED_CTX,
					'production' as never,
					{ kind: 'inline', bytes: 64, value: hostileProxy },
					(val) => ({ ...val }),
				),
			).toThrow(RedactionGuardViolationError);
		});
	});

	describe('5. Cross-Track Leaks (Track 1 Hooks, Track 4 Agents, Track 5 Telemetry)', () => {
		it('[P0 CROSS-TRACK] Track 1 PublicExecutionCursorFeedService MUST fail closed or redact instead of stamping redacted:true on raw secrets when no redactor is configured', async () => {
			const feed = new PublicExecutionCursorFeedService();
			feed.configure({
				source: {
					fetchAfter: async () => [
						{
							eventId: 'evt-1',
							executionId: 'exec-1',
							executionKind: 'workflow_v2',
							status: 'completed',
							timestamp: '2026-11-30T12:00:00.000Z',
							securityContext: STRICT_REDACTED_CTX as never,
							rawPayload: {
								apiKey: 'sk-prod-exfiltrated-9999',
								customerSsn: '123-45-6789',
							},
						},
					],
				},
			});

			const batch = await feed.readBatch({ limit: 10, maxBytes: 64 * 1024 });
			const emitted = batch.events[0];
			expect(
				emitted && JSON.stringify(emitted.payload),
				'Default cursor feed must never emit raw secrets stamped redacted:true',
			).not.toContain('sk-prod-exfiltrated-9999');
		});

		it('[P0 CROSS-TRACK] Track 5 TelemetryRedactionGate MUST fail closed when no redaction hook is configured and MUST verify actual inline byte size', () => {
			const gate = new TelemetryRedactionGate();
			const envelope = {
				eventId: 'evt-1',
				cursor: 'c-1',
				executionId: 'exec-1',
				executionKind: 'workflow_v2' as const,
				status: 'completed',
				timestamp: '2026-11-30T12:00:00.000Z',
				securityContext: STRICT_REDACTED_CTX,
				payload: {
					kind: 'inline' as const,
					value: { apiKey: 'sk-prod-exfiltrated-9999', padding: 'A'.repeat(100_000) },
					bytes: 1, // Forged byte count claiming 1 byte for a 100KB payload
					redacted: true,
				},
			};

			const result = gate.verifyAndRedact(envelope as never);
			expect(result.accepted).toBe(false);
		});

		it('[P0 CROSS-TRACK] Track 4 ControlPlaneAgentSseBridge MUST fail closed without viewerFilter, catch filter throws, and sanitize newlines against SSE frame injection', () => {
			const secretChunk: LifecycleEvent = {
				type: 'step:stream-chunk',
				executionId: 'exec-1\nevent: injected\ndata: {"pwn":true}',
				stepId: 'step-1',
				nodeId: 'node-1',
				nodeName: 'Agent',
				iteration: 0,
				at: '2026-11-30T12:00:00.000Z',
				ephemeral: true,
				round: 0,
				sequence: 1,
				chunkType: 'text_delta' as never,
				payload: { token: 'Bearer agent-secret-token' },
			};

			// 1. No viewerFilter must fail closed (null) under redacted securityContext
			const unwiredBridge = new ControlPlaneAgentSseBridge();
			expect(
				unwiredBridge.toSseFrame(secretChunk, 'unauthorized-viewer', STRICT_REDACTED_CTX),
			).toBeNull();

			// 2. Throwing viewerFilter must fail closed (null) instead of crashing
			const throwingBridge = new ControlPlaneAgentSseBridge({
				beforeStreamChunkPush: () => {
					throw new Error('RBAC service unreachable');
				},
			});
			expect(throwingBridge.toSseFrame(secretChunk, 'viewer-1', STRICT_REDACTED_CTX)).toBeNull();

			// 3. formatSseWireFrame must strip CR/LF from id/event to prevent SSE frame injection
			const allowBridge = new ControlPlaneAgentSseBridge({
				beforeStreamChunkPush: ({ chunk }) => ({ allow: true, payload: chunk.payload }),
			});
			const allowedFrame = allowBridge.toSseFrame(secretChunk, 'admin', STRICT_REDACTED_CTX);
			expect(allowedFrame).not.toBeNull();
			const wire = allowBridge.formatSseWireFrame(allowedFrame!);
			expect(wire).not.toContain('\nevent: injected\n');
		});
	});

	describe('6. What Held Up', () => {
		it('[HELD UP] Core primitives that resisted bypass', async () => {
			const child = deriveChildSecurityContext(STRICT_REDACTED_CTX, {
				projectId: 'proj-child',
				redactionFloor: { version: 2, production: false, manual: false, source: 'workflow' },
			});
			expect(child.redactionFloor.production).toBe(true);
			expect(child.redactionFloor.manual).toBe(true);
			expect(child.redactionFloor.source).toBe('inherited');
			expect(Object.isFrozen(child)).toBe(true);
			expect(Object.isFrozen(child.redactionFloor)).toBe(true);

			const resolver = new UnifiedCredentialResolverService();
			let released = 0;
			resolver.registerProvider({
				sourceKind: 'runtime-rule',
				supports: () => true,
				resolve: async () => ({
					sourceKind: 'runtime-rule',
					data: { k: 'v' },
					allowedDomains: [],
					release: () => {
						released += 1;
					},
				}),
			});
			await expect(
				resolver.resolve(STRICT_REDACTED_CTX, {
					sourceKind: 'caller-obo',
					credentialType: 'oauth2',
					nodeType: 'n8n-nodes-base.httpRequest',
				}),
			).rejects.toThrow(/onBehalfOf/i);
			await expect(
				resolver.resolve(STRICT_REDACTED_CTX, {
					sourceKind: 'runtime-rule',
					credentialType: 'httpHeaderAuth',
					nodeType: 'n8n-nodes-base.httpRequest',
					targetHost: 'api.example.com',
				}),
			).rejects.toThrow(/allowedDomains/i);
			expect(released).toBe(1);

			const hook = new LivePushRedactionHook();
			hook.setRevealChecker(async () => {
				throw new Error('boom');
			});
			const res = await hook.onBeforeStreamChunkPush(
				{
					executionId: 'e1',
					workflowId: 'w1',
					mode: 'production' as never,
					viewerUserId: 'v1',
					securityContext: STRICT_REDACTED_CTX,
				},
				{
					nodeName: 'Agent',
					executionId: 'e1',
					content: 'secret',
				},
			);
			expect(res.content).toBe(REDACTED_STREAM_PLACEHOLDER);

			const secret = 's'.repeat(40);
			const bound = mintActionToken(secret, 'credentials:read', {
				executionId: 'exec-1',
				projectId: 'proj-1',
			});
			expect(() =>
				verifyActionToken(secret, bound, 'credentials:read', {
					executionId: 'exec-1',
					projectId: 'proj-2',
				}),
			).toThrow(InvalidActionTokenError);
			const algNoneToken = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ scope: 'credentials:read', iss: 'n8n-engine-dp', aud: 'n8n-cp', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')}.`;
			expect(() => verifyActionToken(secret, algNoneToken, 'credentials:read')).toThrow(
				InvalidActionTokenError,
			);
		});
	});
});
