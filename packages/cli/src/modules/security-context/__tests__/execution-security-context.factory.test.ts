import { mock } from 'vitest-mock-extended';

import type { InstanceRedactionEnforcementService } from '@/modules/redaction/instance-redaction-enforcement.service';
import type { OwnershipService } from '@/services/ownership.service';

import {
	ExecutionSecurityContextFactory,
	SecurityContextAdmissionError,
} from '../execution-security-context.factory';

describe('ExecutionSecurityContextFactory', () => {
	const instanceRedactionEnforcement = mock<InstanceRedactionEnforcementService>();
	const ownershipService = mock<OwnershipService>();
	const factory = new ExecutionSecurityContextFactory(
		instanceRedactionEnforcement,
		ownershipService,
	);

	beforeEach(() => {
		vi.resetAllMocks();
	});

	it('constructs a frozen ExecutionSecurityContext applying the stricter instance floor', async () => {
		instanceRedactionEnforcement.get.mockResolvedValue('production');
		ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-1' } as never);

		const ctx = await factory.createForAdmission({
			workflow: { id: 'wf-1', settings: { redactionPolicy: 'none' } },
			actor: { kind: 'user', id: 'user-1' },
			authMethod: 'session',
			trustSource: 'cp-sts',
		});

		expect(ctx).toEqual({
			actor: { kind: 'user', id: 'user-1' },
			authMethod: 'session',
			projectId: 'proj-1',
			redactionFloor: {
				version: 2,
				production: true,
				manual: false,
				source: 'instance',
			},
			trustSource: 'cp-sts',
		});
		expect(Object.isFrozen(ctx)).toBe(true);
		expect(Object.isFrozen(ctx.redactionFloor)).toBe(true);
	});

	it('fails closed when the instance redaction floor lookup throws', async () => {
		instanceRedactionEnforcement.get.mockRejectedValue(new Error('redis timeout'));
		ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-1' } as never);

		await expect(
			factory.createForAdmission({
				workflow: { id: 'wf-1', settings: { redactionPolicy: 'none' } },
				actor: { kind: 'user', id: 'user-1' },
				authMethod: 'session',
			}),
		).rejects.toThrow(SecurityContextAdmissionError);
	});

	it('re-derives child projectId and preserves parent redactionFloor on cross-project sub-workflow calls', async () => {
		instanceRedactionEnforcement.get.mockResolvedValue('off');
		ownershipService.getWorkflowProjectCached.mockResolvedValue({ id: 'proj-child' } as never);

		const parentContext = Object.freeze({
			actor: { kind: 'user' as const, id: 'human-1' },
			authMethod: 'oauth2' as const,
			projectId: 'proj-parent',
			redactionFloor: {
				version: 2 as const,
				production: true,
				manual: true,
				source: 'instance' as const,
			},
			trustSource: 'cp-sts' as const,
		});

		const child = await factory.createForAdmission({
			workflow: { id: 'wf-child', settings: { redactionPolicy: 'none' } },
			actor: { kind: 'agent', id: 'agent-7' },
			authMethod: 'service-account',
			parentContext,
		});

		expect(child.projectId).toBe('proj-child');
		expect(child.actor).toEqual({ kind: 'agent', id: 'agent-7' });
		expect(child.onBehalfOf).toEqual({ kind: 'user', id: 'human-1' });
		expect(child.redactionFloor).toEqual({
			version: 2,
			production: true,
			manual: true,
			source: 'inherited',
		});
	});

	it('projects ExecutionSecurityContext onto Engine v2 CallerContext', async () => {
		instanceRedactionEnforcement.get.mockResolvedValue('off');

		const ctx = await factory.createForAdmission({
			workflow: { id: 'wf-2', settings: { redactionPolicy: 'non-manual' } },
			actor: { kind: 'agent', id: 'agent-1' },
			onBehalfOf: { kind: 'user', id: 'human-9' },
			authMethod: 'oauth2',
			projectId: 'proj-2',
			trustSource: 'cp-sts',
		});

		const callerContext = factory.toCallerContext(ctx, 'integrated');

		expect(callerContext).toEqual({
			userId: 'human-9',
			projectId: 'proj-2',
			hostMode: 'integrated',
			securityContext: ctx,
		});
	});
});
