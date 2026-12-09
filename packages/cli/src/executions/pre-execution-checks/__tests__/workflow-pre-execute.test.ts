import type { Project } from '@n8n/db';
import type { PolicyViolation } from '@n8n/decorators';
import type { IConnections, IWorkflowBase, Workflow } from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import { SubWorkflowCallCarrier } from '../sub-workflow-call-carrier';
import { WorkflowPreExecute } from '../workflow-pre-execute';

import { PreExecuteBlockedError } from '@/errors/pre-execute-blocked.error';
import type { ExternalHooks } from '@/external-hooks';
import type { NodeTypes } from '@/node-types';
import type { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import type { OwnershipService } from '@/services/ownership.service';
import type { WorkflowHookContextService } from '@/workflow-hook-context.service';

describe('WorkflowPreExecute', () => {
	const externalHooks = mock<ExternalHooks>();
	const workflowContext = mock<WorkflowHookContextService>();
	const nodeTypes = mock<NodeTypes>();
	const policyEnforcementService = mock<PolicyEnforcementService>();
	const ownershipService = mock<OwnershipService>();
	const preExecute = new WorkflowPreExecute(
		externalHooks,
		workflowContext,
		nodeTypes,
		policyEnforcementService,
		ownershipService,
	);

	const workflowData = mock<IWorkflowBase>({
		id: 'wf-1',
		name: 'Test',
		nodes: [],
		connections: {},
		staticData: {},
		settings: {},
		activeVersionId: 'v1',
		active: true,
	});

	beforeEach(() => {
		vi.clearAllMocks();
		externalHooks.hasHook.mockReturnValue(true);
		externalHooks.run.mockResolvedValue(undefined);
		policyEnforcementService.hasChecksFor.mockReturnValue(false);
		policyEnforcementService.enforceExecutionAdmission.mockReset();
		ownershipService.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: 'project-1' }));
	});

	it('runs workflow.preExecute before a row would be created', async () => {
		await preExecute.run(workflowData, 'webhook', 'user');

		expect(externalHooks.run).toHaveBeenCalledWith('workflow.preExecute', [
			expect.objectContaining({ id: 'wf-1' }),
			'webhook',
			workflowContext,
			'user',
			undefined,
			undefined,
		]);
	});

	it('passes the calling workflow to workflow.preExecute for a sub-workflow run', async () => {
		await preExecute.run(
			workflowData,
			'integrated',
			undefined,
			undefined,
			'project-1',
			'parent-wf',
		);

		expect(externalHooks.run).toHaveBeenCalledWith('workflow.preExecute', [
			expect.objectContaining({ id: 'wf-1' }),
			'integrated',
			workflowContext,
			undefined,
			{ id: 'parent-wf' },
			expect.any(SubWorkflowCallCarrier),
		]);
	});

	it('does not run the hook when none is registered', async () => {
		externalHooks.hasHook.mockReturnValue(false);

		await preExecute.run(workflowData, 'webhook');

		expect(externalHooks.run).not.toHaveBeenCalled();
	});

	it('wraps a hook throw as PreExecuteBlockedError so callers can tell it from other failures', async () => {
		const blocked = new UserError('execution limit reached');
		externalHooks.run.mockRejectedValue(blocked);

		await expect(preExecute.run(workflowData, 'webhook')).rejects.toSatisfy(
			(error: unknown) => error instanceof PreExecuteBlockedError && error.cause === blocked,
		);
	});

	it('does not wrap errors that happen before the hook runs', async () => {
		externalHooks.hasHook.mockImplementation(() => {
			throw new Error('hook registry failed');
		});

		await expect(preExecute.run(workflowData, 'webhook')).rejects.toSatisfy(
			(error: unknown) =>
				error instanceof Error &&
				!(error instanceof PreExecuteBlockedError) &&
				error.message === 'hook registry failed',
		);
	});

	it('passes pin data on the Workflow given to the hook and returns that instance', async () => {
		const pinData = { NodeA: [{ json: { a: 1 } }] };

		const workflow = await preExecute.run(workflowData, 'manual', undefined, pinData);

		expect(workflow?.pinData).toEqual(pinData);
		expect(externalHooks.run).toHaveBeenCalledWith('workflow.preExecute', [
			workflow,
			'manual',
			workflowContext,
			undefined,
			undefined,
			undefined,
		]);
	});

	it('writes hook mutations on the Workflow back onto workflowData', async () => {
		const startNode = {
			id: 'start',
			name: 'Start',
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0] as [number, number],
			parameters: {},
		};
		const addedNode = {
			id: 'added',
			name: 'Added',
			type: 'n8n-nodes-base.noop',
			typeVersion: 1,
			position: [200, 0] as [number, number],
			parameters: {},
		};
		const connections: IConnections = {
			Start: { main: [[{ node: 'Added', type: 'main', index: 0 }]] },
		};

		externalHooks.run.mockImplementation(async (_name, args) => {
			const workflow = args![0] as Workflow;
			workflow.overrideStaticData({ limit: 1 });
			workflow.settings = { ...workflow.settings, timezone: 'UTC' };
			workflow.name = 'Renamed';
			workflow.setConnections(connections);
			workflow.setPinData({ Start: [{ json: { pinned: true } }] });
			workflow.setNodes([startNode, addedNode]);
		});

		const data: IWorkflowBase = {
			...workflowData,
			nodes: [startNode],
			connections: {},
			staticData: undefined,
			settings: {},
		};

		await preExecute.run(data, 'webhook');

		expect(data.staticData).toMatchObject({ limit: 1 });
		expect(data.settings).toMatchObject({ timezone: 'UTC' });
		expect(data.name).toBe('Renamed');
		expect(data.connections).toEqual(connections);
		expect(data.pinData).toEqual({ Start: [{ json: { pinned: true } }] });
		expect(data.nodes).toEqual([startNode, addedNode]);
	});

	it('does not clear pinData on workflowData when the hook was not given pin data', async () => {
		const pinData = { NodeA: [{ json: { a: 1 } }] };
		const data: IWorkflowBase = { ...workflowData, pinData };

		await preExecute.run(data, 'webhook');

		expect(data.pinData).toEqual(pinData);
	});

	it('writes back cleared pin data when the hook was given pins and clears them', async () => {
		const pinData = { NodeA: [{ json: { a: 1 } }] };
		const data: IWorkflowBase = { ...workflowData, pinData };
		externalHooks.run.mockImplementation(async (_name, args) => {
			(args![0] as Workflow).setPinData(undefined);
		});

		await preExecute.run(data, 'manual', undefined, pinData);

		expect(data.pinData).toBeUndefined();
	});

	describe('sub-workflow call hook', () => {
		const onlyHooks = (...names: string[]) =>
			externalHooks.hasHook.mockImplementation((name) => names.includes(name));

		const runAsSubWorkflow = async (data: IWorkflowBase = workflowData) =>
			await preExecute.run(data, 'integrated', undefined, undefined, 'project-1', 'parent-wf');

		it('runs workflow.preSubWorkflowCall for a sub-workflow run', async () => {
			await runAsSubWorkflow();

			expect(externalHooks.run).toHaveBeenCalledWith('workflow.preSubWorkflowCall', [
				{ callerWorkflowId: 'parent-wf', targetWorkflowId: 'wf-1', targetWorkflowName: 'Test' },
				expect.any(SubWorkflowCallCarrier),
			]);
		});

		it('does not run it when no workflow called this one', async () => {
			await preExecute.run(workflowData, 'webhook', 'user');

			expect(externalHooks.run).not.toHaveBeenCalledWith(
				'workflow.preSubWorkflowCall',
				expect.anything(),
			);
		});

		it('gives workflow.preExecute the carrier that the caller hook filled', async () => {
			externalHooks.run.mockImplementation(async (name, args) => {
				if (name === 'workflow.preSubWorkflowCall') {
					(args![1] as SubWorkflowCallCarrier).set('secret-token');
				}
			});

			await runAsSubWorkflow();

			const preExecuteArgs = externalHooks.run.mock.calls.find(
				([name]) => name === 'workflow.preExecute',
			)![1] as unknown[];
			const carrier = preExecuteArgs[5] as SubWorkflowCallCarrier;
			expect(carrier.get()).toBe('secret-token');
		});

		it('runs the caller hook before workflow.preExecute', async () => {
			await runAsSubWorkflow();

			expect(externalHooks.run.mock.calls.map(([name]) => name)).toEqual([
				'workflow.preSubWorkflowCall',
				'workflow.preExecute',
			]);
		});

		it('runs the caller hook when no workflow.preExecute hook is registered', async () => {
			onlyHooks('workflow.preSubWorkflowCall');

			await runAsSubWorkflow();

			expect(externalHooks.run).toHaveBeenCalledTimes(1);
			expect(externalHooks.run).toHaveBeenCalledWith(
				'workflow.preSubWorkflowCall',
				expect.anything(),
			);
		});

		it('gives workflow.preExecute no carrier when the run has no caller', async () => {
			await preExecute.run(workflowData, 'webhook', 'user');

			const [, args] = externalHooks.run.mock.calls[0];
			expect((args as unknown[])[5]).toBeUndefined();
		});

		it('blocks the run and skips workflow.preExecute when the caller hook throws', async () => {
			const blocked = new UserError('token exchange failed');
			externalHooks.run.mockImplementation(async (name) => {
				if (name === 'workflow.preSubWorkflowCall') throw blocked;
			});

			await expect(runAsSubWorkflow()).rejects.toSatisfy(
				(error: unknown) => error instanceof PreExecuteBlockedError && error.cause === blocked,
			);

			expect(externalHooks.run).not.toHaveBeenCalledWith('workflow.preExecute', expect.anything());
		});

		it('does not run the caller hook when admission refuses the run', async () => {
			policyEnforcementService.hasChecksFor.mockReturnValue(true);
			policyEnforcementService.enforceExecutionAdmission.mockRejectedValue(
				new PolicyViolationError([{ message: 'Execution blocked' } as PolicyViolation]),
			);

			await expect(runAsSubWorkflow()).rejects.toBeInstanceOf(PolicyViolationError);

			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('does not write the carrier value onto the workflow data', async () => {
			externalHooks.run.mockImplementation(async (name, args) => {
				if (name === 'workflow.preSubWorkflowCall') {
					(args![1] as SubWorkflowCallCarrier).set('secret-token');
				}
			});
			const data: IWorkflowBase = { ...workflowData };

			const workflow = await runAsSubWorkflow(data);

			expect(JSON.stringify(data)).not.toContain('secret-token');
			expect(JSON.stringify([workflow?.staticData, workflow?.settings])).not.toContain(
				'secret-token',
			);
		});
	});

	describe('execution admission', () => {
		const refusal = () =>
			new PolicyViolationError([{ message: 'Execution blocked' } as PolicyViolation]);

		beforeEach(() => {
			policyEnforcementService.hasChecksFor.mockReturnValue(true);
		});

		it('enforces admission before the hook runs', async () => {
			await preExecute.run(workflowData, 'webhook', 'user');

			const [enforceOrder] =
				policyEnforcementService.enforceExecutionAdmission.mock.invocationCallOrder;
			const [hookOrder] = externalHooks.run.mock.invocationCallOrder;
			expect(enforceOrder).toBeLessThan(hookOrder);
		});

		it('enforces admission when no hook is registered', async () => {
			externalHooks.hasHook.mockReturnValue(false);

			await preExecute.run(workflowData, 'webhook');

			expect(policyEnforcementService.enforceExecutionAdmission).toHaveBeenCalledTimes(1);
			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('rejects with the policy violation itself and does not run the hook', async () => {
			const error = refusal();
			policyEnforcementService.enforceExecutionAdmission.mockRejectedValue(error);

			await expect(preExecute.run(workflowData, 'webhook')).rejects.toBe(error);

			expect(externalHooks.run).not.toHaveBeenCalled();
		});

		it('passes the project id to the admission context', async () => {
			await preExecute.run(workflowData, 'webhook', undefined, undefined, 'project-1');

			expect(policyEnforcementService.enforceExecutionAdmission).toHaveBeenCalledWith(
				expect.objectContaining({ projectId: 'project-1', mode: 'webhook' }),
				{ kind: 'system', reason: 'execution' },
			);
			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
		});
	});
});
