import type { Logger } from '@n8n/backend-common';
import type { ExecutionAdmissionContextV2 } from '@n8n/hooks-api';
import type { Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { ExternalHooks } from '@/external-hooks';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';

import { PublicExecutionAdmissionHooksService } from '../public-execution-admission-hooks.service';

const baseContext: ExecutionAdmissionContextV2 = {
	executionId: 'exec-1',
	workflowId: 'wf-1',
	workflowName: 'Test workflow',
	workflowActive: true,
	executionKind: 'workflow_v2',
	mode: 'manual',
	securityContext: {
		actor: { id: 'user-1', type: 'person' },
		authMethod: 'session-cookie',
		projectId: 'proj-1',
		redactionFloor: { policy: 'non-manual', enforcedByLicense: true },
		trustSource: 'local',
	},
};

describe('PublicExecutionAdmissionHooksService', () => {
	let externalHooks: ExternalHooks;
	let hookContextService: WorkflowHookContextService;
	let logger: Logger;
	let service: PublicExecutionAdmissionHooksService;
	let workflow: Workflow;

	beforeEach(() => {
		externalHooks = mock<ExternalHooks>();
		vi.mocked(externalHooks.run).mockResolvedValue(undefined);
		hookContextService = mock<WorkflowHookContextService>();
		logger = mock<Logger>();
		workflow = mock<Workflow>({ id: 'wf-1', name: 'Test workflow', active: true });
		service = new PublicExecutionAdmissionHooksService(
			externalHooks,
			hookContextService,
			logger,
			50,
		);
	});

	it('allows execution when v1 bridge and v2 handlers allow', async () => {
		service.onPreExecute(async () => ({ action: 'allow' }));

		const decision = await service.runPreExecute(baseContext, workflow);

		expect(decision).toEqual({ action: 'allow' });
		expect(externalHooks.run).toHaveBeenCalledWith('workflow.preExecute', [
			workflow,
			'manual',
			hookContextService,
			undefined,
		]);
	});

	it('bridges v1 workflow.preExecute when workflow is supplied on context without leaking it to v2 handlers', async () => {
		let receivedKeys: string[] = [];
		service.onPreExecute(async (ctx) => {
			receivedKeys = Object.keys(ctx);
			return { action: 'allow' };
		});

		const decision = await service.runPreExecute({ ...baseContext, workflow });

		expect(decision).toEqual({ action: 'allow' });
		expect(externalHooks.run).toHaveBeenCalledWith('workflow.preExecute', [
			workflow,
			'manual',
			hookContextService,
			undefined,
		]);
		expect(receivedKeys).not.toContain('workflow');
	});

	it('denies execution when v1 workflow.preExecute bridge throws', async () => {
		vi.mocked(externalHooks.run).mockRejectedValueOnce(new Error('Plan quota exceeded'));

		const decision = await service.runPreExecute(baseContext, workflow);

		expect(decision).toEqual({
			action: 'deny',
			code: 'V1_PRE_EXECUTE_DENIED',
			reason: 'Plan quota exceeded',
		});
	});

	it('returns explicit deny decision from a v2 handler', async () => {
		service.onPreExecute(async () => ({
			action: 'deny',
			code: 'POLICY_DENIED',
			reason: 'Tenant suspended',
		}));

		const decision = await service.runPreExecute(baseContext);

		expect(decision).toEqual({
			action: 'deny',
			code: 'POLICY_DENIED',
			reason: 'Tenant suspended',
		});
	});

	it('fails closed when a v2 admission handler throws or times out', async () => {
		service.onPreExecute(async () => await new Promise(() => {}));

		const decision = await service.runPreExecute(baseContext);

		expect(decision.action).toBe('deny');
		if (decision.action === 'deny') {
			expect(decision.code).toBe('ADMISSION_HOOK_ERROR');
		}
		expect(logger.error).toHaveBeenCalledTimes(1);
	});

	it('fails closed when a v2 admission handler returns a malformed decision', async () => {
		service.onPreExecute(async () => ({ action: 'block' }) as never);

		const decision = await service.runPreExecute(baseContext);

		expect(decision.action).toBe('deny');
		if (decision.action === 'deny') {
			expect(decision.code).toBe('ADMISSION_HOOK_INVALID_DECISION');
		}
		expect(logger.error).toHaveBeenCalledTimes(1);
	});
});
