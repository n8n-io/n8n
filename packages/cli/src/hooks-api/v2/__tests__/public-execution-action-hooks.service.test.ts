import type { Logger } from '@n8n/backend-common';
import type { ExecutionActionContextV2 } from '@n8n/hooks-api';
import { mock } from 'vitest-mock-extended';

import { PublicExecutionActionHooksService } from '../public-execution-action-hooks.service';

const baseActionContext: ExecutionActionContextV2 = {
	executionId: 'exec-1',
	workflowId: 'wf-1',
	stepId: 'step-tool-1',
	stepKind: 'spawned',
	round: 2,
	targetNodeName: 'HTTP Request',
	targetType: 'tool',
	arguments: { url: 'https://api.example.com/delete' },
	securityContext: {
		actor: { id: 'agent-1', type: 'agent' },
		onBehalfOf: { id: 'user-1', type: 'person' },
		authMethod: 'internal-sts',
		projectId: 'proj-1',
		redactionFloor: { policy: 'all', enforcedByLicense: true },
		trustSource: 'cp-sts',
	},
};

describe('PublicExecutionActionHooksService', () => {
	let logger: Logger;
	let service: PublicExecutionActionHooksService;

	beforeEach(() => {
		logger = mock<Logger>();
		service = new PublicExecutionActionHooksService(logger, 50);
	});

	it('allows dispatched action when no handlers deny/hold/simulate', async () => {
		service.onBeforeActionDispatch(async () => ({ action: 'allow' }));

		const decision = await service.runBeforeActionDispatch(baseActionContext);

		expect(decision).toEqual({ action: 'allow' });
	});

	it('supports simulate decision for dry-run / evaluation layers', async () => {
		service.onBeforeActionDispatch(async () => ({
			action: 'simulate',
			syntheticOutput: { status: 200, dryRun: true },
		}));

		const decision = await service.runBeforeActionDispatch(baseActionContext);

		expect(decision).toEqual({
			action: 'simulate',
			syntheticOutput: { status: 200, dryRun: true },
		});
	});

	it('supports hold decision for human-in-the-loop approval', async () => {
		service.onBeforeActionDispatch(async () => ({
			action: 'hold',
			holdReason: 'Requires manager approval for destructive tool call',
		}));

		const decision = await service.runBeforeActionDispatch(baseActionContext);

		expect(decision).toEqual({
			action: 'hold',
			holdReason: 'Requires manager approval for destructive tool call',
		});
	});

	it('fails closed (deny) when an action hook throws or times out', async () => {
		service.onBeforeActionDispatch(async () => {
			throw new Error('guardrail service unreachable');
		});

		const decision = await service.runBeforeActionDispatch(baseActionContext);

		expect(decision).toEqual({
			action: 'deny',
			code: 'ACTION_HOOK_ERROR',
			reason: 'guardrail service unreachable',
		});
		expect(logger.error).toHaveBeenCalledTimes(1);
	});

	it('fails closed (deny) when an action hook returns a malformed decision', async () => {
		service.onBeforeActionDispatch(async () => ({ action: 'bogus' }) as never);

		const decision = await service.runBeforeActionDispatch(baseActionContext);

		expect(decision.action).toBe('deny');
		if (decision.action === 'deny') {
			expect(decision.code).toBe('ACTION_HOOK_INVALID_DECISION');
		}
		expect(logger.error).toHaveBeenCalledTimes(1);
	});
});
