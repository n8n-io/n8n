import type { WorkflowPublishedDataService } from '@n8n/backend-services';
import type { WorkflowEntity, WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import type { Lease } from '@n8n/leases';
import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import type { LeasedTriggerRegistry } from 'n8n-core';
import type { INode, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { Workflow } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import type { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import type { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import type { NonWebhookTriggerRegistrar } from '@/workflows/triggers/non-webhook-trigger-registrar';
import type { TriggerExecutionContextFactory } from '@/workflows/triggers/trigger-execution-context.factory';
import { WorkflowTriggerLeaseHolder } from '@/workflows/triggers/workflow-trigger-lease-holder';

import { createNodeTypes, logger, node } from './trigger-test-utils';

vi.mock('@/workflow-execute-additional-data');

describe('WorkflowTriggerLeaseHolder', () => {
	const repository = mock<WorkflowTriggerRegistrationRepository>();
	const publishedDataService = mock<WorkflowPublishedDataService>();
	const policy = mock<LeasedTriggerPolicy>();
	const registry = mock<LeasedTriggerRegistry>();
	const registrar = mock<NonWebhookTriggerRegistrar>();
	const contextFactory = mock<TriggerExecutionContextFactory>();
	const workflowExecutionService = mock<WorkflowExecutionService>();
	const additionalData = mock<IWorkflowExecuteAdditionalData>();
	const getTriggerFunctions = vi.fn();
	const getPollFunctions = vi.fn();

	const workflowId = 'wf-1';
	const nodeId = 'node-1';
	const row = {
		workflowId,
		nodeId,
		registrationId: 'reg-1',
		versionId: 'v-stale',
		replicaCount: 1,
	};

	let holder: WorkflowTriggerLeaseHolder;
	let abort: AbortController;
	let lease: Lease<LeaseTransaction>;

	const publish = (nodes: INode[]) => {
		const workflow = mock<WorkflowEntity>({
			id: workflowId,
			name: 'Test workflow',
			settings: {},
			staticData: {},
		});
		publishedDataService.getPublishedWorkflowData.mockResolvedValue({
			workflow,
			publishedVersion: { nodes, connections: {} } as never,
		});
		return workflow;
	};

	const contextOptions = () => registrar.createRegistrationContext.mock.calls[0][1];

	beforeEach(() => {
		vi.clearAllMocks();
		abort = new AbortController();
		lease = {
			kind: 'workflow-trigger',
			key: `${workflowId}:${nodeId}`,
			data: { registrationId: row.registrationId },
			group: undefined,
			fencingToken: 1,
			signal: abort.signal,
			ready: vi.fn().mockResolvedValue(undefined),
			isHeld: vi.fn(),
		};
		repository.findByRegistrationId.mockResolvedValue(row);
		policy.isLeased.mockReturnValue(true);
		publish([node(nodeId, 'trigger')]);
		vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(additionalData);
		contextFactory.loadPublishedWorkflowData.mockResolvedValue(mock());
		registrar.createRegistrationContext.mockReturnValue({
			activationMode: 'activate',
			executionMode: 'trigger',
			additionalData,
			getTriggerFunctions,
			getPollFunctions,
			scheduleCollectionSession: mock(),
		});
		registry.addTriggers.mockResolvedValue(undefined);
		registry.removeTriggers.mockResolvedValue(undefined);

		holder = new WorkflowTriggerLeaseHolder(
			logger,
			repository,
			publishedDataService,
			policy,
			registry,
			registrar,
			contextFactory,
			workflowExecutionService,
			createNodeTypes(),
		);
	});

	it('arms its node in activate mode, then reports the lease ready', async () => {
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		expect(registrar.createRegistrationContext).toHaveBeenCalledWith(
			expect.objectContaining({ id: workflowId }),
			expect.objectContaining({ activationMode: 'activate', executionMode: 'trigger' }),
		);
		expect(registry.addTriggers).toHaveBeenCalledWith(
			workflowId,
			expect.any(Workflow),
			[nodeId],
			additionalData,
			'trigger',
			'activate',
			getTriggerFunctions,
			getPollFunctions,
		);
		expect(registry.addTriggers.mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(lease.ready).mock.invocationCallOrder[0],
		);
		abort.abort();
		await held;
	});

	it('disarms only its node and returns when the lease signal aborts', async () => {
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());
		expect(registry.removeTriggers).not.toHaveBeenCalled();

		abort.abort();

		await expect(held).resolves.toBeUndefined();
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});

	it('disarms and rethrows a runtime failure after the lease is ready', async () => {
		const held = holder.hold(lease);
		const failure = new Error('connection lost');
		const settled = held.catch((error: unknown) => error);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		await contextOptions().onTriggerFailure({ error: failure } as never);

		expect(await settled).toBe(failure);
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});

	it('fails the start and disarms when a trigger reports an error while arming', async () => {
		const failure = new Error('connection lost');
		registry.addTriggers.mockImplementation(async () => {
			await contextOptions().onTriggerFailure({ error: failure } as never);
		});

		await expect(holder.hold(lease)).rejects.toBe(failure);

		expect(lease.ready).not.toHaveBeenCalled();
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});

	it('throws before ready and removes nothing when arming fails', async () => {
		registry.addTriggers.mockRejectedValue(new Error('arming failed'));

		await expect(holder.hold(lease)).rejects.toThrow('arming failed');

		expect(lease.ready).not.toHaveBeenCalled();
		expect(registry.removeTriggers).not.toHaveBeenCalled();
	});

	it('throws before ready when the registration row is gone', async () => {
		repository.findByRegistrationId.mockResolvedValue(null);

		await expect(holder.hold(lease)).rejects.toThrow(UnexpectedError);

		expect(repository.findByRegistrationId).toHaveBeenCalledWith('reg-1');
		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
	});

	it('throws before ready when the workflow has no published version', async () => {
		publishedDataService.getPublishedWorkflowData.mockResolvedValue(null);

		await expect(holder.hold(lease)).rejects.toThrow(UnexpectedError);

		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
	});

	it('throws before ready when the published version has no such node', async () => {
		publish([node('other-node', 'trigger')]);

		await expect(holder.hold(lease)).rejects.toThrow(UnexpectedError);

		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
	});

	it('throws before ready when the node is disabled in the published version', async () => {
		publish([node(nodeId, 'trigger', { disabled: true })]);

		await expect(holder.hold(lease)).rejects.toThrow(UnexpectedError);

		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
	});

	it('throws before ready when the node is no longer a leased trigger', async () => {
		policy.isLeased.mockReturnValue(false);

		await expect(holder.hold(lease)).rejects.toThrow(UnexpectedError);

		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
	});

	it('hands the registration a run function that calls the workflow execution service', async () => {
		workflowExecutionService.runWorkflow.mockResolvedValue('exec-1');
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		const { runWorkflow } = contextOptions();
		const workflowData = mock<WorkflowEntity>();
		const triggerNode = node(nodeId, 'trigger');
		const result = await runWorkflow?.(workflowData, triggerNode, [[]], additionalData, 'trigger');

		expect(result).toBe('exec-1');
		expect(workflowExecutionService.runWorkflow).toHaveBeenCalledWith(
			workflowData,
			triggerNode,
			[[]],
			additionalData,
			'trigger',
		);
		abort.abort();
		await held;
	});

	it('rethrows the runtime failure when disarming fails too', async () => {
		registry.removeTriggers.mockRejectedValue(new Error('close failed'));
		const held = holder.hold(lease);
		const failure = new Error('connection lost');
		const settled = held.catch((error: unknown) => error);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		await contextOptions().onTriggerFailure({ error: failure } as never);

		expect(await settled).toBe(failure);
		expect(registry.removeTriggers).toHaveBeenCalledTimes(1);
	});

	it('returns without arming when the lease signal is already aborted', async () => {
		abort.abort();

		await expect(holder.hold(lease)).resolves.toBeUndefined();

		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
		expect(registry.removeTriggers).not.toHaveBeenCalled();
	});

	it('releases the expression isolate when arming fails', async () => {
		let releaseIsolate: ReturnType<typeof vi.spyOn> | undefined;
		registry.addTriggers.mockImplementation(async (_id, armed) => {
			releaseIsolate = vi.spyOn(armed.expression, 'releaseIsolate');
			throw new Error('arming failed');
		});

		await expect(holder.hold(lease)).rejects.toThrow('arming failed');

		expect(releaseIsolate).toHaveBeenCalledTimes(1);
	});

	it('disarms and rethrows when ready rejects after arming', async () => {
		vi.mocked(lease.ready).mockRejectedValue(new Error('lease ended'));

		await expect(holder.hold(lease)).rejects.toThrow('lease ended');

		expect(registry.addTriggers).toHaveBeenCalledTimes(1);
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});
});
