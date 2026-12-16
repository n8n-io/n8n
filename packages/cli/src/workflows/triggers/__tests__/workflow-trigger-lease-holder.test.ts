import type { WorkflowPublishedDataService } from '@n8n/backend-services';
import type {
	WorkflowEntity,
	WorkflowHistory,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import type { Lease } from '@n8n/leases';
import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import type { LeasedTriggerRegistry } from 'n8n-core';
import type { INode, IWorkflowExecuteAdditionalData } from 'n8n-workflow';
import { Workflow, WorkflowExpression } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import type { WorkflowExecutionService } from '@/workflows/workflow-execution.service';
import type { WorkflowStaticDataService } from '@/workflows/workflow-static-data.service';
import type { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import type { NonWebhookTriggerRegistrar } from '@/workflows/triggers/non-webhook-trigger-registrar';
import type {
	TriggerExecutionContextFactory,
	TriggerFailureHandler,
} from '@/workflows/triggers/trigger-execution-context.factory';
import { WorkflowTriggerLeaseHolder } from '@/workflows/triggers/workflow-trigger-lease-holder';
import { LeasedTriggerStartRefusedError } from '@/errors/leased-trigger-start-refused.error';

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
	const workflowStaticDataService = mock<WorkflowStaticDataService>();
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
	let lease: Lease<LeaseTransaction, 'workflow-trigger'>;

	const publish = (nodes: INode[]) => {
		const workflow = mock<WorkflowEntity>({
			id: workflowId,
			name: 'Test workflow',
			settings: {},
			staticData: {},
		});
		const publishedVersion = mock<WorkflowHistory>();
		publishedVersion.nodes = nodes;
		publishedVersion.connections = {};
		publishedDataService.getPublishedWorkflowData.mockResolvedValue({ workflow, publishedVersion });
		return workflow;
	};

	const contextOptions = () => registrar.createRegistrationContext.mock.calls[0][1];
	const reportTriggerFailure = (error: Error) => {
		const payload = mock<Parameters<TriggerFailureHandler>[0]>();
		payload.error = error;
		contextOptions().onTriggerFailure(payload);
	};

	beforeEach(() => {
		vi.clearAllMocks();
		abort = new AbortController();
		lease = {
			kind: 'workflow-trigger',
			key: { workflowId: row.workflowId, nodeId: row.nodeId },
			data: { registrationId: row.registrationId },
			group: undefined,
			fencingToken: 1,
			signal: abort.signal,
			ready: vi.fn().mockResolvedValue(undefined),
			isHeld: vi.fn(),
		};
		repository.findByPositions.mockResolvedValue([row]);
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
			workflowStaticDataService,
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

	it('shares the static data of triggers already armed for the workflow directly before arming', async () => {
		const acquireIsolate = vi.spyOn(WorkflowExpression.prototype, 'acquireIsolate');
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		const armed = registry.addTriggers.mock.calls[0][1];
		expect(registry.shareStaticData).toHaveBeenCalledWith(armed, new Set([nodeId]));
		expect(acquireIsolate.mock.invocationCallOrder[0]).toBeLessThan(
			registry.shareStaticData.mock.invocationCallOrder[0],
		);
		expect(registry.shareStaticData.mock.invocationCallOrder[0]).toBeLessThan(
			registry.addTriggers.mock.invocationCallOrder[0],
		);
		acquireIsolate.mockRestore();
		abort.abort();
		await held;
	});

	it('saves the static data after arming and again after disarming', async () => {
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		const armed = registry.addTriggers.mock.calls[0][1];
		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledTimes(1);
		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledWith(armed);
		expect(registry.addTriggers.mock.invocationCallOrder[0]).toBeLessThan(
			workflowStaticDataService.saveStaticData.mock.invocationCallOrder[0],
		);

		abort.abort();
		await held;

		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledTimes(2);
		expect(registry.removeTriggers.mock.invocationCallOrder[0]).toBeLessThan(
			workflowStaticDataService.saveStaticData.mock.invocationCallOrder[1],
		);
	});

	it('shares static data for a second node of the workflow only after the first node is armed', async () => {
		const otherNodeId = 'node-2';
		publish([node(nodeId, 'trigger'), node(otherNodeId, 'trigger')]);
		repository.findByPositions.mockImplementation(async ([position]) => [
			{ ...row, nodeId: position.nodeId },
		]);
		let finishArming: () => void = () => {};
		registry.addTriggers.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishArming = resolve)),
		);
		const otherAbort = new AbortController();
		const otherLease = {
			...lease,
			key: { workflowId, nodeId: otherNodeId },
			signal: otherAbort.signal,
			ready: vi.fn().mockResolvedValue(undefined),
		};

		const held = holder.hold(lease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(1));
		const otherHeld = holder.hold(otherLease);
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(registry.shareStaticData).toHaveBeenCalledTimes(1);

		finishArming();
		await vi.waitFor(() => expect(otherLease.ready).toHaveBeenCalled());

		expect(registry.shareStaticData).toHaveBeenCalledTimes(2);
		expect(registry.shareStaticData).toHaveBeenLastCalledWith(
			expect.any(Workflow),
			new Set([otherNodeId]),
		);
		abort.abort();
		otherAbort.abort();
		await Promise.all([held, otherHeld]);
	});

	it('loads the static data for a second node only after the disarm of the first node saved it', async () => {
		const otherNodeId = 'node-2';
		publish([node(nodeId, 'trigger'), node(otherNodeId, 'trigger')]);
		repository.findByPositions.mockImplementation(async ([position]) => [
			{ ...row, nodeId: position.nodeId },
		]);
		const saved = { 'node:node-1': { cursor: 2 } };
		workflowStaticDataService.getStaticDataById.mockResolvedValue(saved);
		let finishDisarm: () => void = () => {};
		registry.removeTriggers.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishDisarm = resolve)),
		);
		const otherAbort = new AbortController();
		const otherLease = {
			...lease,
			key: { workflowId, nodeId: otherNodeId },
			signal: otherAbort.signal,
			ready: vi.fn().mockResolvedValue(undefined),
		};

		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());
		abort.abort();
		await vi.waitFor(() => expect(registry.removeTriggers).toHaveBeenCalledTimes(1));
		const otherHeld = holder.hold(otherLease);
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(workflowStaticDataService.getStaticDataById).toHaveBeenCalledTimes(1);

		finishDisarm();
		await held;
		await vi.waitFor(() => expect(otherLease.ready).toHaveBeenCalled());

		expect(workflowStaticDataService.getStaticDataById).toHaveBeenCalledTimes(2);
		expect(workflowStaticDataService.saveStaticData.mock.invocationCallOrder[1]).toBeLessThan(
			workflowStaticDataService.getStaticDataById.mock.invocationCallOrder[1],
		);
		const armed = registry.shareStaticData.mock.calls[1][0];
		expect(armed.staticData).toEqual(saved);
		otherAbort.abort();
		await otherHeld;
	});

	it('disarms outside the turn when an arm of another node of the workflow does not finish', async () => {
		const otherNodeId = 'node-2';
		publish([node(nodeId, 'trigger'), node(otherNodeId, 'trigger')]);
		repository.findByPositions.mockImplementation(async ([position]) => [
			{ ...row, nodeId: position.nodeId },
		]);
		const otherAbort = new AbortController();
		const otherLease = {
			...lease,
			key: { workflowId, nodeId: otherNodeId },
			signal: otherAbort.signal,
			ready: vi.fn().mockResolvedValue(undefined),
		};

		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());
		registry.addTriggers.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		void holder.hold(otherLease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(2));

		vi.useFakeTimers();
		try {
			abort.abort();
			await vi.advanceTimersByTimeAsync(9_999);
			expect(registry.removeTriggers).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			await held;
		} finally {
			vi.useRealTimers();
		}

		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledTimes(2);
	});

	it('returns without arming when its lease aborts while another node of the workflow is still arming', async () => {
		const otherNodeId = 'node-2';
		publish([node(nodeId, 'trigger'), node(otherNodeId, 'trigger')]);
		repository.findByPositions.mockImplementation(async ([position]) => [
			{ ...row, nodeId: position.nodeId },
		]);
		let finishArming: () => void = () => {};
		registry.addTriggers.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishArming = resolve)),
		);
		const otherAbort = new AbortController();
		const otherLease = {
			...lease,
			key: { workflowId, nodeId: otherNodeId },
			signal: otherAbort.signal,
			ready: vi.fn().mockResolvedValue(undefined),
		};

		const held = holder.hold(lease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(1));
		const otherHeld = holder.hold(otherLease);
		await new Promise((resolve) => setTimeout(resolve, 10));
		otherAbort.abort();

		await expect(otherHeld).resolves.toBeUndefined();
		expect(registry.addTriggers).toHaveBeenCalledTimes(1);
		expect(otherLease.ready).not.toHaveBeenCalled();

		finishArming();
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());
		expect(registry.addTriggers).toHaveBeenCalledTimes(1);
		abort.abort();
		await held;
	});

	it('keeps a third node of the workflow waiting until the first node is armed when the second aborts', async () => {
		const secondNodeId = 'node-2';
		const thirdNodeId = 'node-3';
		publish([node(nodeId, 'trigger'), node(secondNodeId, 'trigger'), node(thirdNodeId, 'trigger')]);
		repository.findByPositions.mockImplementation(async ([position]) => [
			{ ...row, nodeId: position.nodeId },
		]);
		let finishArming: () => void = () => {};
		registry.addTriggers.mockImplementationOnce(
			async () => await new Promise<void>((resolve) => (finishArming = resolve)),
		);
		const leaseFor = (id: string, controller: AbortController) => ({
			...lease,
			key: { workflowId, nodeId: id },
			signal: controller.signal,
			ready: vi.fn().mockResolvedValue(undefined),
		});
		const secondAbort = new AbortController();
		const thirdAbort = new AbortController();
		const thirdLease = leaseFor(thirdNodeId, thirdAbort);

		const held = holder.hold(lease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(1));
		const secondHeld = holder.hold(leaseFor(secondNodeId, secondAbort));
		await new Promise((resolve) => setTimeout(resolve, 10));
		secondAbort.abort();
		await secondHeld;
		const thirdHeld = holder.hold(thirdLease);
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(registry.addTriggers).toHaveBeenCalledTimes(1);

		finishArming();
		await vi.waitFor(() => expect(thirdLease.ready).toHaveBeenCalled());
		expect(registry.addTriggers).toHaveBeenCalledTimes(2);
		abort.abort();
		thirdAbort.abort();
		await Promise.all([held, thirdHeld]);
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

		reportTriggerFailure(failure);

		expect(await settled).toBe(failure);
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});

	it('fails the start and disarms when a trigger reports an error while arming', async () => {
		const failure = new Error('connection lost');
		registry.addTriggers.mockImplementation(async () => {
			reportTriggerFailure(failure);
		});

		await expect(holder.hold(lease)).rejects.toBe(failure);

		expect(lease.ready).not.toHaveBeenCalled();
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});

	it('throws before ready, removes nothing and releases the isolate when arming fails', async () => {
		let releaseIsolate: ReturnType<typeof vi.spyOn> | undefined;
		registry.addTriggers.mockImplementation(async (_id, armed) => {
			releaseIsolate = vi.spyOn(armed.expression, 'releaseIsolate');
			throw new Error('arming failed');
		});

		await expect(holder.hold(lease)).rejects.toThrow('arming failed');

		expect(lease.ready).not.toHaveBeenCalled();
		expect(registry.removeTriggers).not.toHaveBeenCalled();
		expect(releaseIsolate).toHaveBeenCalledTimes(1);
	});

	it.each([
		['the registration row is gone', () => repository.findByPositions.mockResolvedValue([])],
		[
			'the registration was replaced',
			() => repository.findByPositions.mockResolvedValue([{ ...row, registrationId: 'reg-2' }]),
		],
		[
			'the workflow has no published version',
			() => publishedDataService.getPublishedWorkflowData.mockResolvedValue(null),
		],
		['the published version has no such node', () => publish([node('other-node', 'trigger')])],
		[
			'the node is disabled in the published version',
			() => publish([node(nodeId, 'trigger', { disabled: true })]),
		],
		['the node is no longer a leased trigger', () => policy.isLeased.mockReturnValue(false)],
	])('throws before ready when %s', async (_name, setup) => {
		setup();

		await expect(holder.hold(lease)).rejects.toThrow(UnexpectedError);

		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
	});

	it('hands the registration a run function that runs the workflow through the lease fence', async () => {
		workflowExecutionService.runFencedWorkflow.mockResolvedValue('exec-1');
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		const { runWorkflow } = contextOptions();
		const workflowData = mock<WorkflowEntity>();
		const triggerNode = node(nodeId, 'trigger');
		const result = await runWorkflow?.(workflowData, triggerNode, [[]], additionalData, 'trigger');

		expect(result).toBe('exec-1');
		expect(workflowExecutionService.runFencedWorkflow).toHaveBeenCalledWith(
			lease,
			workflowData,
			triggerNode,
			[[]],
			additionalData,
			'trigger',
		);
		abort.abort();
		await held;
	});

	it('disarms and returns when the lease check refuses an execution after ready', async () => {
		const refusal = new LeasedTriggerStartRefusedError();
		workflowExecutionService.runFencedWorkflow.mockRejectedValue(refusal);
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		const { runWorkflow } = contextOptions();
		await expect(
			runWorkflow?.(
				mock<WorkflowEntity>(),
				node(nodeId, 'trigger'),
				[[]],
				additionalData,
				'trigger',
			),
		).rejects.toBe(refusal);

		await expect(held).resolves.toBeUndefined();
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});

	it('skips ready, disarms and returns when the lease check refuses an execution while arming', async () => {
		workflowExecutionService.runFencedWorkflow.mockRejectedValue(
			new LeasedTriggerStartRefusedError(),
		);
		registry.addTriggers.mockImplementation(async () => {
			await contextOptions()
				.runWorkflow?.(
					mock<WorkflowEntity>(),
					node(nodeId, 'trigger'),
					[[]],
					additionalData,
					'trigger',
				)
				.catch(() => {});
		});

		await expect(holder.hold(lease)).resolves.toBeUndefined();

		expect(lease.ready).not.toHaveBeenCalled();
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});

	it('keeps holding when the run function fails with another error', async () => {
		const failure = new Error('start failed');
		workflowExecutionService.runFencedWorkflow.mockRejectedValue(failure);
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		const { runWorkflow } = contextOptions();
		await expect(
			runWorkflow?.(
				mock<WorkflowEntity>(),
				node(nodeId, 'trigger'),
				[[]],
				additionalData,
				'trigger',
			),
		).rejects.toBe(failure);

		expect(registry.removeTriggers).not.toHaveBeenCalled();
		abort.abort();
		await expect(held).resolves.toBeUndefined();
	});

	it('rethrows the runtime failure when disarming fails too', async () => {
		registry.removeTriggers.mockRejectedValue(new Error('close failed'));
		const held = holder.hold(lease);
		const failure = new Error('connection lost');
		const settled = held.catch((error: unknown) => error);
		await vi.waitFor(() => expect(lease.ready).toHaveBeenCalled());

		reportTriggerFailure(failure);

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

	it('disarms and rethrows when ready rejects after arming', async () => {
		vi.mocked(lease.ready).mockRejectedValue(new Error('lease ended'));

		await expect(holder.hold(lease)).rejects.toThrow('lease ended');

		expect(registry.addTriggers).toHaveBeenCalledTimes(1);
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));
	});
});
