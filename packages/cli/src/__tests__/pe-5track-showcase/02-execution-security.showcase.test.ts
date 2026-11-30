import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import type { OwnershipService } from '@/services/ownership.service';

import { requireCapability, tryLoadModule } from './showcase-helpers';

describe('Track 2 — Execution Security (Before/After Architectural Showcase)', () => {
	it('constructs a sealed ExecutionSecurityContext and enforces monotonic boundary narrowing across sub-executions', async () => {
		const factoryMod = await tryLoadModule<{
			ExecutionSecurityContextFactory: new (
				redaction: InstanceRedactionEnforcementService,
				ownership: OwnershipService,
			) => {
				createForAdmission: (input: Record<string, unknown>) => Promise<{
					actor: { kind: string; id: string };
					onBehalfOf?: { kind: string; id: string };
					projectId: string;
					redactionFloor: { manual: boolean; production: boolean };
				}>;
				toCallerContext: (
					ctx: unknown,
					hostMode: string,
				) => { userId?: string; projectId?: string; securityContext?: unknown };
			};
		}>('@/modules/security-context/execution-security-context.factory');

		const { ExecutionSecurityContextFactory } = requireCapability(
			factoryMod,
			'DEFECT (Baseline): No ExecutionSecurityContextFactory exists to seal actor, OBO, projectId, and redactionFloor at admission',
		);

		const redactionEnforcement = mock<InstanceRedactionEnforcementService>();
		(redactionEnforcement as unknown as Record<string, unknown>).getEffectivePolicy = async () => ({
			redactManualExecutions: false,
			redactProductionExecutions: true,
		});
		const ownership = mock<OwnershipService>();
		ownership.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-alpha' } as never);

		const factory = new ExecutionSecurityContextFactory(redactionEnforcement, ownership);

		const rootCtx = await factory.createForAdmission({
			workflow: { id: 'wf-root', settings: {} },
			actor: { kind: 'service-account', id: 'svc-scheduler' },
			onBehalfOf: { kind: 'user', id: 'user-alice' },
			authMethod: 'session',
			projectId: 'proj-alpha',
		});

		expect(Object.isFrozen(rootCtx)).toBe(true);
		expect(rootCtx.onBehalfOf).toEqual({ kind: 'user', id: 'user-alice' });
		expect(rootCtx.projectId).toBe('proj-alpha');
		expect(rootCtx.redactionFloor.production).toBe(true);

		const callerCtx = factory.toCallerContext(rootCtx, 'production');
		expect(callerCtx.userId).toBe('user-alice');
		expect(callerCtx.projectId).toBe('proj-alpha');
		expect(callerCtx.securityContext).toBe(rootCtx);

		// Sub-execution attempting to weaken parent's production redaction floor must fail monotonically
		(redactionEnforcement as unknown as Record<string, unknown>).getEffectivePolicy = async () => ({
			redactManualExecutions: false,
			redactProductionExecutions: false,
		});
		const childCtx = await factory.createForAdmission({
			workflow: { id: 'wf-child', settings: {} },
			actor: { kind: 'service-account', id: 'svc-scheduler' },
			authMethod: 'internal',
			projectId: 'proj-alpha',
			parentContext: rootCtx,
		});
		expect(
			childCtx.redactionFloor.production,
			'Child sub-execution must never weaken parent redactionFloor',
		).toBe(true);
	});

	it('fails closed in LivePushRedactionHook when reveal check is unwired or throws', async () => {
		const redactionMod = await tryLoadModule<{
			REDACTED_STREAM_PLACEHOLDER: string;
			LivePushRedactionHook: new () => {
				setRevealChecker: (checker: () => Promise<boolean>) => void;
				onBeforeNodeAfterPush: (
					ctx: Record<string, unknown>,
					payload: { nodeName: string; executionId: string; data: Record<string, unknown> },
				) => Promise<{ data: Record<string, unknown> }>;
				onBeforeStreamChunkPush: (
					ctx: Record<string, unknown>,
					payload: { nodeName: string; executionId: string; content: string },
				) => Promise<{ content: string }>;
			};
		}>('@/modules/redaction/live-push-redaction-hook');

		const { LivePushRedactionHook, REDACTED_STREAM_PLACEHOLDER } = requireCapability(
			redactionMod,
			'DEFECT (Baseline): No fail-closed LivePushRedactionHook exists; live push fails open on unprivileged viewers',
		);

		const hook = new LivePushRedactionHook();
		// Even if RBAC checker throws an error, hook MUST fail closed
		hook.setRevealChecker(async () => {
			throw new Error('RBAC service unreachable');
		});

		const ctx = {
			executionId: 'exec-sec-1',
			workflowId: 'wf-sec-1',
			mode: 'production',
			viewerUserId: 'viewer-1',
			securityContext: {
				actor: { kind: 'user', id: 'owner-1' },
				authMethod: 'session',
				projectId: 'proj-alpha',
				redactionFloor: { manual: false, production: true },
				trustSource: 'local',
			},
		};

		const nodeResult = await hook.onBeforeNodeAfterPush(ctx, {
			nodeName: 'HTTP Request',
			executionId: 'exec-sec-1',
			data: { authorization: 'Bearer top-secret', status: 'success' },
		});
		expect(nodeResult.data.redacted).toBe(true);
		expect(JSON.stringify(nodeResult.data)).not.toContain('top-secret');

		const chunkResult = await hook.onBeforeStreamChunkPush(ctx, {
			nodeName: 'Ops Agent',
			executionId: 'exec-sec-1',
			content: 'Customer password is hunter2',
		});
		expect(chunkResult.content).toBe(REDACTED_STREAM_PLACEHOLDER);
	});

	it('enforces principal-keyed ICredentialProvider seam, OBO requirement, allowedDomains, and lease release', async () => {
		const credMod = await tryLoadModule<{
			CredentialResolutionError: new (...args: unknown[]) => Error;
			UnifiedCredentialResolverService: new () => {
				registerProvider: (provider: Record<string, unknown>) => void;
				resolve: (ctx: unknown, req: Record<string, unknown>) => Promise<{ release: () => void }>;
				withCredentialLease: <T>(
					ctx: unknown,
					req: Record<string, unknown>,
					fn: (lease: { data: Record<string, unknown> }) => Promise<T>,
				) => Promise<T>;
			};
		}>('@/modules/security-context/unified-credential-resolver.service');

		const { UnifiedCredentialResolverService } = requireCapability(
			credMod,
			'DEFECT (Baseline): No principal-keyed ICredentialProvider / UnifiedCredentialResolverService seam exists',
		);

		const resolver = new UnifiedCredentialResolverService();
		let releasedCount = 0;

		resolver.registerProvider({
			sourceKind: 'runtime-rule',
			supports: () => true,
			resolve: async () => ({
				credentialId: 'cred-rt-1',
				credentialType: 'httpHeaderAuth',
				data: { apiKey: 'leased-secret' },
				allowedDomains: ['api.internal.example.com'],
				release: () => {
					releasedCount += 1;
				},
			}),
		});

		const ctxWithoutObo = {
			actor: { kind: 'user', id: 'user-1' },
			authMethod: 'session',
			projectId: 'proj-alpha',
			redactionFloor: { manual: false, production: true },
			trustSource: 'local',
		};

		// 1. caller-obo without onBehalfOf fails closed
		await expect(
			resolver.resolve(ctxWithoutObo, {
				sourceKind: 'caller-obo',
				credentialId: 'cred-1',
				credentialType: 'oauth2',
			}),
		).rejects.toThrow(/onBehalfOf/i);

		// 2. runtime-rule to disallowed host fails closed AND releases lease
		await expect(
			resolver.resolve(ctxWithoutObo, {
				sourceKind: 'runtime-rule',
				credentialId: 'cred-rt-1',
				credentialType: 'httpHeaderAuth',
				targetHost: 'evil.attacker.com',
			}),
		).rejects.toThrow(/allowedDomains/i);
		expect(releasedCount).toBe(1);

		// 3. runtime-rule to allowed host succeeds and releases lease in finally
		const value = await resolver.withCredentialLease(
			ctxWithoutObo,
			{
				sourceKind: 'runtime-rule',
				credentialId: 'cred-rt-1',
				credentialType: 'httpHeaderAuth',
				targetHost: 'api.internal.example.com',
			},
			async (lease) => lease.data.apiKey,
		);
		expect(value).toBe('leased-secret');
		expect(releasedCount).toBe(2);
	});
});
