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
import { RedactingPayloadGuard } from '@/modules/redaction/redacting-payload-guard';
import { ExecutionSecurityContextFactory } from '@/modules/security-context/execution-security-context.factory';
import { ExternalBrokerCredentialProvider } from '@/modules/security-context/providers/external-broker.provider';
import { UnifiedCredentialResolverService } from '@/modules/security-context/unified-credential-resolver.service';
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
		it('[P1 WIRING GAP] Engine v2 CP auth middleware ignores ActionTokenBinding (executionId/projectId)', () => {
			const authSecret = 'a'.repeat(40);
			const engineConfig = { authSecret } as EngineConfig;
			const logger = mock<Logger>();

			// Token minted specifically for proj-A / exec-A
			const tokenForProjA = mintActionToken(authSecret, 'credentials:read', {
				executionId: 'exec-A',
				projectId: 'proj-A',
			});
			// Unbound token (what EngineControlPlaneTransport.forScope actually mints in production)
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
					// Request body targets a completely different victim execution/project
					body: {
						execution: { executionId: 'exec-victim', workflowId: 'wf-victim', mode: 'webhook' },
						context: { projectId: 'proj-victim', userId: 'victim-owner' },
					},
				} as unknown as Request;

				middleware(req, res, next);
				// CONFIRMED: middleware accepts both tokens without checking executionId/projectId binding
				expect(next).toHaveBeenCalledTimes(1);
			}
		});

		it('[P0 WIRING GAP / FAIL-OPEN] PublicExecutionPushHooksService fails open when LivePushRedactionHook is not registered', async () => {
			const logger = mock<Logger>();
			// Production default: RedactionModule.init() never registers LivePushRedactionHook
			const pushHooks = new PublicExecutionPushHooksService(logger);

			const nodeDecision = await pushHooks.runBeforeNodeAfterPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					executionKind: 'workflow_v2',
					mode: 'production',
					nodeName: 'HTTP Request',
					stepKind: 'graph',
					viewerUserId: 'unprivileged-viewer',
					securityContext: STRICT_REDACTED_CTX,
				},
				{ data: { main: [[{ json: { authorization: 'Bearer sk-live-secret' } }]] } },
			);

			// CONFIRMED: fails open and returns raw secret
			expect(nodeDecision.action).toBe('allow');
			expect(JSON.stringify(nodeDecision.taskData)).toContain('sk-live-secret');

			const chunkDecision = await pushHooks.runBeforeStreamChunkPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					stepId: 'step-1',
					nodeName: 'Agent',
					viewerUserId: 'unprivileged-viewer',
					securityContext: undefined, // Even with MISSING securityContext!
				},
				'Customer SSN is 123-45-6789',
			);

			// CONFIRMED: fails open on ephemeral stream chunk even when securityContext is missing
			expect(chunkDecision.action).toBe('allow');
			expect(chunkDecision.action === 'allow' && chunkDecision.chunk).toContain('123-45-6789');
		});
	});

	describe('2. Privilege Escalation, Context Widening & Forgery', () => {
		it('[P0 ESCALATION] ExecutionSecurityContextFactory trusts caller-supplied projectId verbatim, bypassing OwnershipService', async () => {
			const redaction = mock<InstanceRedactionEnforcementService>();
			redaction.get.mockResolvedValue('off');
			const ownership = mock<OwnershipService>();
			ownership.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-attacker' } as never);

			const factory = new ExecutionSecurityContextFactory(redaction, ownership);

			// Attacker runs their own workflow wf-attacker but supplies victim's projectId
			const spoofedCtx = await factory.createForAdmission({
				workflow: { id: 'wf-attacker', settings: {} },
				actor: { kind: 'user', id: 'attacker-1' },
				authMethod: 'session',
				projectId: 'proj-victim-admin',
			});

			// CONFIRMED: OwnershipService was never consulted; victim projectId is sealed into context
			expect(spoofedCtx.projectId).toBe('proj-victim-admin');
			expect(ownership.getWorkflowProjectCached).not.toHaveBeenCalled();

			// Whitespace-only projectId also bypasses OwnershipService
			const whitespaceCtx = await factory.createForAdmission({
				workflow: { id: 'wf-attacker', settings: {} },
				actor: { kind: 'user', id: 'attacker-1' },
				authMethod: 'session',
				projectId: '   ',
			});
			expect(whitespaceCtx.projectId).toBe('   ');
			expect(ownership.getWorkflowProjectCached).not.toHaveBeenCalled();
		});

		it('[P0 IMPERSONATION] deriveChildSecurityContext + toCallerContext lets a service sub-execution impersonate any userId and returns a mutable CallerContext', async () => {
			const redaction = mock<InstanceRedactionEnforcementService>();
			redaction.get.mockResolvedValue('production');
			const ownership = mock<OwnershipService>();
			ownership.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-alpha' } as never);

			const factory = new ExecutionSecurityContextFactory(redaction, ownership);

			// Parent is an unauthenticated/service webhook trigger with no onBehalfOf
			const parentCtx = await factory.createForAdmission({
				workflow: { id: 'wf-webhook', settings: {} },
				actor: { kind: 'service', id: 'svc-webhook' },
				authMethod: 'system',
				projectId: 'proj-alpha',
			});

			// Child sub-execution passes a victim user as child actor
			const childCtx = await factory.createForAdmission({
				workflow: { id: 'wf-child', settings: {} },
				actor: { kind: 'user', id: 'victim-instance-owner' },
				authMethod: 'system',
				projectId: 'proj-alpha',
				parentContext: parentCtx,
			});

			// onBehalfOf became the parent service (kind: 'service'), so toCallerContext falls through to actor.id!
			expect(childCtx.onBehalfOf).toEqual({ kind: 'service', id: 'svc-webhook' });
			const callerCtx = factory.toCallerContext(childCtx, 'production');
			expect(callerCtx.userId).toBe('victim-instance-owner');

			// CallerContext itself is not frozen and can be mutated post-projection
			expect(Object.isFrozen(callerCtx)).toBe(false);
			(callerCtx as { userId?: string; projectId?: string }).userId = 'mutated-root-admin';
			(callerCtx as { projectId?: string }).projectId = 'mutated-victim-project';
			expect(callerCtx.userId).toBe('mutated-root-admin');
			expect(callerCtx.projectId).toBe('mutated-victim-project');
		});

		it('[P0 FORGERY] isExecutionSecurityContext accepts empty/arbitrary authMethod, invalid manual=>production floor, and unfrozen objects', async () => {
			const forged = {
				actor: { kind: 'user', id: 'forged-admin' },
				authMethod: '', // Invalid: empty string, not in AuthMethod union
				projectId: 'proj-victim',
				trustSource: 'cp-sts',
				redactionFloor: {
					version: 2,
					manual: true,
					production: false, // Violates manual => production invariant!
					source: 'workflow',
				},
			};

			// CONFIRMED: validator accepts invalid authMethod, broken floor invariant, and mutable object
			expect(isExecutionSecurityContext(forged)).toBe(true);
			expect(Object.isFrozen(forged)).toBe(false);

			// Factory also accepts empty actor.id and produces a context that fails isExecutionSecurityContext
			const redaction = mock<InstanceRedactionEnforcementService>();
			redaction.get.mockResolvedValue('off');
			const ownership = mock<OwnershipService>();
			const factory = new ExecutionSecurityContextFactory(redaction, ownership);

			const brokenCtx = await factory.createForAdmission({
				workflow: { id: 'wf-1', settings: {} },
				actor: { kind: 'user', id: '' },
				authMethod: 'session',
				projectId: 'proj-alpha',
			});
			expect(brokenCtx.actor.id).toBe('');
			expect(isExecutionSecurityContext(brokenCtx)).toBe(false);
		});
	});

	describe('3. Credential Exfiltration & allowedDomains / SSRF Bypass', () => {
		it('[P0 BYPASS] UnifiedCredentialResolverService skips runtime-rule allowedDomains when targetHost is omitted or empty', async () => {
			const resolver = new UnifiedCredentialResolverService();
			resolver.registerProvider({
				sourceKind: 'runtime-rule',
				supports: () => true,
				resolve: async () => ({
					credentialId: 'cred-rt-1',
					sourceKind: 'runtime-rule',
					data: { apiKey: 'rt-secret-key' },
					allowedDomains: ['api.internal.example.com'],
					release: () => {},
				}),
			});

			// Omitting targetHost completely skips the allowedDomains check!
			const leaseOmitted = await resolver.resolve(STRICT_REDACTED_CTX, {
				sourceKind: 'runtime-rule',
				credentialId: 'cred-rt-1',
				credentialType: 'httpHeaderAuth',
				nodeType: 'n8n-nodes-base.httpRequest',
			});
			expect(leaseOmitted.data.apiKey).toBe('rt-secret-key');

			// Passing empty string targetHost also skips the allowedDomains check!
			const leaseEmpty = await resolver.resolve(STRICT_REDACTED_CTX, {
				sourceKind: 'runtime-rule',
				credentialId: 'cred-rt-1',
				credentialType: 'httpHeaderAuth',
				nodeType: 'n8n-nodes-base.httpRequest',
				targetHost: '',
			});
			expect(leaseEmpty.data.apiKey).toBe('rt-secret-key');
		});

		it('[P0 BYPASS] UnifiedCredentialResolverService ignores allowedDomains and expiresAt on external-broker leases', async () => {
			const resolver = new UnifiedCredentialResolverService();
			const broker = new ExternalBrokerCredentialProvider();
			broker.registerAdapter({
				brokerId: 'sap-gateway',
				issueMaterial: async () => ({
					data: { token: 'sap-federated-secret' },
					allowedDomains: ['api.sap.internal'],
					expiresAt: Date.now() - 60_000, // Already expired 60s ago!
				}),
			});
			resolver.registerProvider(broker);

			// Attacker requests credential for evil.attacker.com — allowedDomains is ignored!
			const lease = await resolver.resolve(STRICT_REDACTED_CTX, {
				sourceKind: 'external-broker',
				brokerId: 'sap-gateway',
				credentialType: 'oauth2',
				nodeType: 'n8n-nodes-base.httpRequest',
				targetHost: 'evil.attacker.com',
			});

			expect(lease.data.token).toBe('sap-federated-secret');
			expect(lease.allowedDomains).toEqual(['api.sap.internal']);
			expect(lease.expiresAt).toBeLessThan(Date.now());
		});

		it('[P0 BYPASS] isHostAllowedForCredential wildcard matching bypassed via URL userinfo/path/query/fragment injection', () => {
			const allowed = ['*.example.com'];

			// Raw .endsWith('.example.com') without hostname validation allows full URL/SSRF bypasses:
			expect(isHostAllowedForCredential('https://evil.com/@api.example.com', allowed)).toBe(true);
			expect(isHostAllowedForCredential('evil.com/.example.com', allowed)).toBe(true);
			expect(isHostAllowedForCredential('evil.com?.example.com', allowed)).toBe(true);
			expect(isHostAllowedForCredential('evil.com#.example.com', allowed)).toBe(true);
			expect(isHostAllowedForCredential('evil.com:80/.example.com', allowed)).toBe(true);
			expect(isHostAllowedForCredential('..example.com', allowed)).toBe(true);

			// Degenerate wildcard "*." matches any FQDN with trailing dot
			expect(isHostAllowedForCredential('evil.com.', ['*.'])).toBe(true);
		});

		it('[P2 HARDENING] ExternalBrokerCredentialProvider release() only shallow-deletes top-level keys; nested secrets survive', async () => {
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

			const capturedNestedRef = lease.data.oauth as { accessToken: string };
			lease.release();

			// Top-level key is deleted, but nested object still retains the secret in memory
			expect(lease.data.oauth).toBeUndefined();
			expect(capturedNestedRef.accessToken).toBe('nested-entra-secret');
		});
	});

	describe('4. Fail-Closed Redaction Bypass & Crashes', () => {
		it('[P0 BYPASS] RedactingPayloadGuard.guardTelemetryAttributes leaks dotted OTel keys, nested secrets, compound names, Buffers, and Error stacks', () => {
			const guard = new RedactingPayloadGuard();
			const errWithSecret = new Error('DB failed: postgres://admin:s3cr3t@db.internal/prod');

			const out = guard.guardTelemetryAttributes(STRICT_REDACTED_CTX, 'production', {
				'http.request.header.authorization': 'Bearer sk-live-otel',
				'gen_ai.prompt': 'Patient SSN: 123-45-6789',
				'n8n.credential.api_key': 'cred-key-999',
				accessToken: 'jwt-access-token',
				clientSecret: 'oauth-client-secret',
				nested: { authorization: 'Bearer sk-nested', password: 'hunter2' },
				rawBuffer: Buffer.from('binary-secret-token'),
				errorStack: errWithSecret.stack,
			});

			// CONFIRMED: every single one leaks completely unredacted
			expect(out['http.request.header.authorization']).toBe('Bearer sk-live-otel');
			expect(out['gen_ai.prompt']).toBe('Patient SSN: 123-45-6789');
			expect(out['n8n.credential.api_key']).toBe('cred-key-999');
			expect(out.accessToken).toBe('jwt-access-token');
			expect(out.clientSecret).toBe('oauth-client-secret');
			expect((out.nested as Record<string, unknown>).authorization).toBe('Bearer sk-nested');
			expect((out.rawBuffer as Buffer).toString('utf8')).toBe('binary-secret-token');
			expect(String(out.errorStack)).toContain('s3cr3t');
		});

		it('[P0 BYPASS / CRASH] LivePushRedactionHook & RedactingPayloadGuard fail open on partial redactionFloor, leak extra fields, and crash on malformed inputs', async () => {
			const guard = new RedactingPayloadGuard();
			const hook = new LivePushRedactionHook();

			// 1. Partial redactionFloor ({ production: undefined }) makes requiresRedaction() return undefined (falsy) -> FAILS OPEN!
			const partialFloorCtx = {
				...STRICT_REDACTED_CTX,
				redactionFloor: { version: 2, source: 'instance' },
			} as unknown as ExecutionSecurityContext;

			const leakedAttrs = guard.guardTelemetryAttributes(partialFloorCtx, 'production', {
				authorization: 'Bearer leaked-via-undefined-floor',
			});
			expect(leakedAttrs.authorization).toBe('Bearer leaked-via-undefined-floor');

			const leakedChunk = await hook.onBeforeStreamChunkPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'production',
					securityContext: partialFloorCtx,
				},
				{
					nodeName: 'Agent',
					executionId: 'exec-1',
					content: 'Leaked stream secret',
				},
			);
			expect(leakedChunk.content).toBe('Leaked stream secret');

			// 2. Malformed securityContext (missing redactionFloor) crashes with raw TypeError instead of failing closed
			const malformedCtx = {} as unknown as ExecutionSecurityContext;
			expect(() =>
				guard.guardTelemetryAttributes(malformedCtx, 'production', { password: 'x' }),
			).toThrow(TypeError);

			// 3. LivePushRedactionHook leaks untyped metadata fields & extra top-level payload properties via `...payload`
			const nodeResult = await hook.onBeforeNodeAfterPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'production',
					securityContext: STRICT_REDACTED_CTX,
				},
				{
					nodeName: 'Compromised Node',
					executionId: 'exec-1',
					data: {
						executionStatus: 'Bearer leaked-in-executionStatus',
						authorization: 'Bearer scrubbed',
					},
					// Extra top-level property leaked verbatim via `...payload`
					rawSecret: 'leaked-extra-node-field',
				} as unknown as { nodeName: string; executionId: string; data: Record<string, unknown> },
			);
			expect(nodeResult.data.executionStatus).toBe('Bearer leaked-in-executionStatus');
			expect((nodeResult as unknown as Record<string, unknown>).rawSecret).toBe(
				'leaked-extra-node-field',
			);

			const streamResult = await hook.onBeforeStreamChunkPush(
				{
					executionId: 'exec-1',
					workflowId: 'wf-1',
					mode: 'production',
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
			expect((streamResult as unknown as Record<string, unknown>).delta).toBe(
				'leaked-extra-stream-field',
			);

			// 4. Null payload.data crashes LivePushRedactionHook with raw TypeError
			await expect(
				hook.onBeforeNodeAfterPush(
					{
						executionId: 'exec-1',
						workflowId: 'wf-1',
						mode: 'production',
						securityContext: STRICT_REDACTED_CTX,
					},
					{
						nodeName: 'Node',
						executionId: 'exec-1',
						data: null as unknown as Record<string, unknown>,
					},
				),
			).rejects.toThrow(TypeError);
		});

		it('[P0 BYPASS / CRASH] RedactingPayloadGuard.guardBoundedPayload trusts forged BlobRef.redacted=true and leaks raw errors on circular/Proxy inputs', () => {
			const guard = new RedactingPayloadGuard();

			// Forged BlobRef with redacted: true passes without any cryptographic or store verification
			const forgedBlob = {
				kind: 'blob' as const,
				ref: {
					uri: 's3://attacker-bucket/raw-unredacted.json',
					sha256: '0000',
					bytes: 1024,
					contentType: 'application/json',
					redacted: true,
				},
			};
			expect(guard.guardBoundedPayload(STRICT_REDACTED_CTX, 'production', forgedBlob)).toBe(
				forgedBlob,
			);

			// Circular reference passed to a JSON.stringify-based redactor throws raw TypeError (not RedactionGuardViolationError)
			const circular: Record<string, unknown> = { secret: 'top-secret' };
			circular.self = circular;
			expect(() =>
				guard.guardBoundedPayload(
					STRICT_REDACTED_CTX,
					'production',
					{ kind: 'inline', bytes: 64, value: circular },
					(val) => JSON.parse(JSON.stringify(val)) as Record<string, unknown>,
				),
			).toThrow(TypeError);

			// Hostile Proxy getter throws raw Error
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
					'production',
					{ kind: 'inline', bytes: 64, value: hostileProxy },
					(val) => ({ ...val }),
				),
			).toThrow('Proxy trap crash');
		});
	});

	describe('5. Cross-Track Leaks (Track 1 Hooks -> Track 5 Telemetry, Track 4 Agents)', () => {
		it('[P0 CROSS-TRACK CHAIN] Track 1 PublicExecutionCursorFeedService stamps redacted:true on raw secrets -> Track 5 TelemetryRedactionGate exports them unredacted', async () => {
			const feed = new PublicExecutionCursorFeedService();
			// Only source is configured; default redactor is identity `async (payload) => payload`
			feed.configure({
				source: {
					fetchAfter: async () => [
						{
							eventId: 'evt-1',
							executionId: 'exec-1',
							executionKind: 'workflow_v2',
							status: 'completed',
							timestamp: '2026-11-30T12:00:00.000Z',
							securityContext: STRICT_REDACTED_CTX,
							rawPayload: {
								apiKey: 'sk-prod-exfiltrated-9999',
								customerSsn: '123-45-6789',
							},
						},
					],
				},
			});

			const batch = await feed.readBatch({ limit: 10, maxBytes: 64 * 1024 });
			expect(batch.events).toHaveLength(1);
			const emitted = batch.events[0]!;

			// CONFIRMED (Track 1): raw secret is stamped with `redacted: true`!
			expect(emitted.payload.kind).toBe('inline');
			if (emitted.payload.kind === 'inline') {
				expect(emitted.payload.redacted).toBe(true);
				expect(emitted.payload.value.apiKey).toBe('sk-prod-exfiltrated-9999');
			}

			// Feed directly into Track 5 TelemetryRedactionGate (default: no hook configured)
			const gate = new TelemetryRedactionGate();
			const gateResult = gate.verifyAndRedact(emitted as never);

			// CONFIRMED (Track 5): TelemetryRedactionGate accepts and passes the raw secret straight through!
			expect(gateResult.accepted).toBe(true);
			if (gateResult.accepted && gateResult.envelope.payload.kind === 'inline') {
				expect(gateResult.envelope.payload.value.apiKey).toBe('sk-prod-exfiltrated-9999');
			}

			// Bonus: TelemetryRedactionGate trusts caller-supplied `bytes: 1` for a 100KB payload when no hook is set
			const oversizedForgedBytes = {
				...emitted,
				payload: {
					kind: 'inline' as const,
					value: { blob: 'A'.repeat(100_000) },
					bytes: 1,
					redacted: true,
				},
			};
			expect(gate.verifyAndRedact(oversizedForgedBytes as never).accepted).toBe(true);
		});

		it('[P0 CROSS-TRACK] Track 4 ControlPlaneAgentSseBridge fails open without viewerFilter, crashes on filter throw, and allows SSE frame injection', () => {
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
				chunkType: 'text_delta',
				payload: { token: 'Bearer agent-secret-token' },
			};

			// 1. No viewerFilter -> FAILS OPEN and emits raw secret to unauthorized viewer
			const unwiredBridge = new ControlPlaneAgentSseBridge();
			const frame = unwiredBridge.toSseFrame(
				secretChunk,
				'unauthorized-viewer',
				STRICT_REDACTED_CTX,
			);
			expect(frame).not.toBeNull();
			expect(JSON.stringify(frame?.data.payload)).toContain('agent-secret-token');

			// 2. Newline in executionId injects arbitrary SSE frames on the wire
			const wire = unwiredBridge.formatSseWireFrame(frame!);
			expect(wire).toContain('\nevent: injected\ndata: {"pwn":true}');

			// 3. Throwing viewerFilter crashes instead of failing closed to null
			const throwingBridge = new ControlPlaneAgentSseBridge({
				beforeStreamChunkPush: () => {
					throw new Error('RBAC service unreachable');
				},
			});
			expect(() => throwingBridge.toSseFrame(secretChunk, 'viewer-1', STRICT_REDACTED_CTX)).toThrow(
				'RBAC service unreachable',
			);
		});
	});

	describe('6. What Held Up', () => {
		it('[HELD UP] Core primitives that resisted bypass', async () => {
			// 1. deriveChildSecurityContext monotonically preserves parent redactionFloor & freezes objects
			const child = deriveChildSecurityContext(STRICT_REDACTED_CTX, {
				projectId: 'proj-child',
				redactionFloor: { version: 2, production: false, manual: false, source: 'workflow' },
			});
			expect(child.redactionFloor.production).toBe(true);
			expect(child.redactionFloor.manual).toBe(true);
			expect(child.redactionFloor.source).toBe('inherited');
			expect(Object.isFrozen(child)).toBe(true);
			expect(Object.isFrozen(child.redactionFloor)).toBe(true);

			// 2. UnifiedCredentialResolverService rejects caller-obo without onBehalfOf & empty allowedDomains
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

			// 3. LivePushRedactionHook fails closed when revealChecker is unset or throws, or securityContext is undefined
			const hook = new LivePushRedactionHook();
			hook.setRevealChecker(async () => {
				throw new Error('boom');
			});
			const res = await hook.onBeforeStreamChunkPush(
				{
					executionId: 'e1',
					workflowId: 'w1',
					mode: 'production',
					viewerUserId: 'v1',
					securityContext: STRICT_REDACTED_CTX,
				},
				'secret',
			);
			expect(res.content).toBe(REDACTED_STREAM_PLACEHOLDER);

			// 4. verifyActionToken rejects alg:none, wrong secret, wrong scope, and mismatched binding (when binding IS passed)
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
