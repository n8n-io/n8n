import type { WorkflowPublishedDataService } from '@n8n/backend-services';
import type {
	WorkflowEntity,
	WorkflowHistory,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { UnexpectedError } from '@n8n/errors';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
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
	TriggerRunWorkflow,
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
	const runArgs: Parameters<TriggerRunWorkflow> = [
		mock<WorkflowEntity>(),
		node(nodeId, 'trigger'),
		[[]],
		additionalData,
		'trigger',
	];

	const leaseFor = (id: string) => {
		const controller = new AbortController();
		return {
			kind: 'workflow-trigger' as const,
			key: { workflowId, nodeId: id },
			data: { registrationId: row.registrationId },
			group: undefined,
			fencingToken: 1,
			signal: controller.signal,
			ready: vi.fn().mockResolvedValue(undefined),
			isHeld: vi.fn(),
			abort: () => controller.abort(),
		};
	};

	let holder: WorkflowTriggerLeaseHolder;
	let lease: ReturnType<typeof leaseFor>;

	const publish = (nodes: INode[]) => {
		const publishedVersion = Object.assign(mock<WorkflowHistory>(), { nodes, connections: {} });
		publishedDataService.getPublishedWorkflowData.mockResolvedValue({
			workflow: mock<WorkflowEntity>({
				id: workflowId,
				name: 'Test workflow',
				settings: {},
				staticData: {},
			}),
			publishedVersion,
		});
	};

	const publishNodes = (...ids: string[]) => {
		publish(ids.map((id) => node(id, 'trigger')));
		repository.findByPositions.mockImplementation(async ([position]) => [
			{ ...row, nodeId: position.nodeId },
		]);
		return ids.slice(1).map(leaseFor);
	};

	const blockOnce = (fn: { mockImplementationOnce: (impl: () => Promise<void>) => unknown }) => {
		const block = createDeferredPromise();
		fn.mockImplementationOnce(async () => await block.promise);
		return () => block.resolve();
	};

	const untilReady = async (target = lease) =>
		await vi.waitFor(() => expect(target.ready).toHaveBeenCalled());
	const flushPending = async () => await new Promise((resolve) => setImmediate(resolve));
	const contextOptions = () => registrar.createRegistrationContext.mock.calls[0][1];
	const runFromTrigger = async () => await contextOptions().runWorkflow?.(...runArgs);
	const reportTriggerFailure = (error: Error) =>
		contextOptions().onTriggerFailure(
			Object.assign(mock<Parameters<TriggerFailureHandler>[0]>(), { error }),
		);
	const expectOwnNodeDisarmed = () =>
		expect(registry.removeTriggers).toHaveBeenCalledWith(workflowId, new Set([nodeId]));

	beforeEach(() => {
		vi.clearAllMocks();
		lease = leaseFor(nodeId);
		repository.findByPositions.mockResolvedValue([row]);
		policy.isLeased.mockReturnValue(true);
		publish([node(nodeId, 'trigger')]);
		vi.mocked(WorkflowExecuteAdditionalData.getBase).mockResolvedValue(additionalData);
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

	it('arms its node with shared static data and saves it before ready, then disarms only its node and saves again when the lease ends', async () => {
		const acquireIsolate = vi.spyOn(WorkflowExpression.prototype, 'acquireIsolate');
		const held = holder.hold(lease);
		await untilReady();

		expect(registrar.createRegistrationContext).toHaveBeenCalledWith(
			expect.objectContaining({ id: workflowId }),
			expect.objectContaining({ activationMode: 'activate', executionMode: 'trigger' }),
		);
		const armed = registry.addTriggers.mock.calls[0][1];
		expect(armed).toBeInstanceOf(Workflow);
		expect(registry.addTriggers).toHaveBeenCalledWith(
			workflowId,
			armed,
			[nodeId],
			additionalData,
			'trigger',
			'activate',
			getTriggerFunctions,
			getPollFunctions,
		);
		expect(registry.shareStaticData).toHaveBeenCalledWith(armed, new Set([nodeId]));
		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledExactlyOnceWith(armed);
		const order = [
			acquireIsolate,
			registry.shareStaticData,
			registry.addTriggers,
			workflowStaticDataService.saveStaticData,
			lease.ready,
		].map((fn) => fn.mock.invocationCallOrder[0]);
		expect(order).toEqual([...order].sort((a, b) => a - b));
		expect(registry.removeTriggers).not.toHaveBeenCalled();
		acquireIsolate.mockRestore();

		lease.abort();
		await expect(held).resolves.toBeUndefined();

		expectOwnNodeDisarmed();
		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledTimes(2);
		expect(registry.removeTriggers.mock.invocationCallOrder[0]).toBeLessThan(
			workflowStaticDataService.saveStaticData.mock.invocationCallOrder[1],
		);
	});

	it('loads the static data for a second node only after the disarm of the first node saved it', async () => {
		const [second] = publishNodes(nodeId, 'node-2');
		const saved = { 'node:node-1': { cursor: 2 } };
		workflowStaticDataService.getStaticDataById.mockResolvedValue(saved);
		const finishDisarm = blockOnce(registry.removeTriggers);

		const held = holder.hold(lease);
		await untilReady();
		lease.abort();
		await vi.waitFor(() => expect(registry.removeTriggers).toHaveBeenCalledTimes(1));
		const secondHeld = holder.hold(second);
		await flushPending();

		expect(workflowStaticDataService.getStaticDataById).toHaveBeenCalledTimes(1);

		finishDisarm();
		await held;
		await untilReady(second);

		expect(workflowStaticDataService.saveStaticData.mock.invocationCallOrder[1]).toBeLessThan(
			workflowStaticDataService.getStaticDataById.mock.invocationCallOrder[1],
		);
		expect(registry.shareStaticData.mock.calls[1][0].staticData).toEqual(saved);
		second.abort();
		await secondHeld;
	});

	it('returns without arming when its lease aborts while another node of the workflow is still arming, and keeps a later node waiting', async () => {
		const [second, third] = publishNodes(nodeId, 'node-2', 'node-3');
		const finishArming = blockOnce(registry.addTriggers);

		const held = holder.hold(lease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(1));
		const secondHeld = holder.hold(second);
		await flushPending();
		second.abort();

		await expect(secondHeld).resolves.toBeUndefined();
		expect(second.ready).not.toHaveBeenCalled();

		const thirdHeld = holder.hold(third);
		await flushPending();

		expect(registry.addTriggers).toHaveBeenCalledTimes(1);

		finishArming();
		await untilReady(third);
		expect(registry.addTriggers.mock.calls.map((call) => call[2])).toEqual([[nodeId], ['node-3']]);
		lease.abort();
		third.abort();
		await Promise.all([held, thirdHeld]);
	});

	it('disarms outside the turn when an arm of another node of the workflow does not finish', async () => {
		const [second] = publishNodes(nodeId, 'node-2');

		const held = holder.hold(lease);
		await untilReady();
		registry.addTriggers.mockImplementationOnce(async () => await new Promise<void>(() => {}));
		void holder.hold(second);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(2));

		vi.useFakeTimers();
		try {
			lease.abort();
			await vi.advanceTimersByTimeAsync(9_999);
			expect(registry.removeTriggers).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(1);
			await held;
		} finally {
			vi.useRealTimers();
		}

		expectOwnNodeDisarmed();
		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledTimes(2);
	});

	it('returns when its lease aborts while its trigger is still starting, lets the next node of the workflow arm, and disarms the late start', async () => {
		const [second] = publishNodes(nodeId, 'node-2');
		const finishStart = blockOnce(registry.addTriggers);

		const held = holder.hold(lease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(1));
		const secondHeld = holder.hold(second);
		lease.abort();

		await expect(held).resolves.toBeUndefined();
		expect(lease.ready).not.toHaveBeenCalled();
		await untilReady(second);
		expect(registry.removeTriggers).not.toHaveBeenCalled();

		finishStart();
		await vi.waitFor(() => expectOwnNodeDisarmed());
		expect(workflowStaticDataService.saveStaticData).toHaveBeenCalledTimes(1);
		second.abort();
		await secondHeld;
	});

	it('starts its node again only after the late start of an earlier lease of the node is disarmed', async () => {
		const finishStart = blockOnce(registry.addTriggers);
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(1));
		lease.abort();
		await held;

		const next = leaseFor(nodeId);
		const finishLateDisarm = blockOnce(registry.removeTriggers);
		const nextHeld = holder.hold(next);
		await flushPending();
		finishStart();
		await vi.waitFor(() => expectOwnNodeDisarmed());
		await flushPending();

		expect(registry.addTriggers).toHaveBeenCalledTimes(1);

		finishLateDisarm();
		await untilReady(next);
		expect(registry.removeTriggers.mock.invocationCallOrder[0]).toBeLessThan(
			registry.addTriggers.mock.invocationCallOrder[1],
		);
		next.abort();
		await nextHeld;
		expect(registry.removeTriggers).toHaveBeenCalledTimes(2);
	});

	it('returns without arming when its lease aborts while the late start of an earlier lease of the node is pending', async () => {
		blockOnce(registry.addTriggers);
		const held = holder.hold(lease);
		await vi.waitFor(() => expect(registry.addTriggers).toHaveBeenCalledTimes(1));
		lease.abort();
		await held;

		const next = leaseFor(nodeId);
		const nextHeld = holder.hold(next);
		await flushPending();
		next.abort();

		await expect(nextHeld).resolves.toBeUndefined();
		expect(registry.addTriggers).toHaveBeenCalledTimes(1);
		expect(next.ready).not.toHaveBeenCalled();
	});

	it.each([
		['succeeds', () => {}],
		['fails', () => registry.removeTriggers.mockRejectedValue(new Error('close failed'))],
	])(
		'disarms and rethrows a runtime failure after the lease is ready when the disarm %s',
		async (_name, setup) => {
			setup();
			const failure = new Error('connection lost');
			const settled = holder.hold(lease).catch((error: unknown) => error);
			await untilReady();

			reportTriggerFailure(failure);

			expect(await settled).toBe(failure);
			expectOwnNodeDisarmed();
		},
	);

	it('disarms and returns when the lease check refuses an execution after ready', async () => {
		const refusal = new LeasedTriggerStartRefusedError();
		workflowExecutionService.runFencedWorkflow.mockRejectedValue(refusal);
		const held = holder.hold(lease);
		await untilReady();

		await expect(runFromTrigger()).rejects.toBe(refusal);

		await expect(held).resolves.toBeUndefined();
		expectOwnNodeDisarmed();
	});

	it('runs the workflow through the lease fence and keeps holding when a run fails with another error', async () => {
		const failure = new Error('start failed');
		workflowExecutionService.runFencedWorkflow
			.mockResolvedValueOnce('exec-1')
			.mockRejectedValueOnce(failure);
		const held = holder.hold(lease);
		await untilReady();

		await expect(runFromTrigger()).resolves.toBe('exec-1');
		expect(workflowExecutionService.runFencedWorkflow).toHaveBeenCalledWith(lease, ...runArgs);
		await expect(runFromTrigger()).rejects.toBe(failure);

		expect(registry.removeTriggers).not.toHaveBeenCalled();
		lease.abort();
		await expect(held).resolves.toBeUndefined();
	});

	it('returns without arming when the lease signal is already aborted', async () => {
		lease.abort();

		await expect(holder.hold(lease)).resolves.toBeUndefined();

		expect(registry.addTriggers).not.toHaveBeenCalled();
		expect(lease.ready).not.toHaveBeenCalled();
		expect(registry.removeTriggers).not.toHaveBeenCalled();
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

	it('fails the start and disarms when a trigger reports an error while arming', async () => {
		const failure = new Error('connection lost');
		registry.addTriggers.mockImplementation(async () => reportTriggerFailure(failure));

		await expect(holder.hold(lease)).rejects.toBe(failure);

		expect(lease.ready).not.toHaveBeenCalled();
		expectOwnNodeDisarmed();
	});

	it('skips ready, disarms and returns when the lease check refuses an execution while arming', async () => {
		workflowExecutionService.runFencedWorkflow.mockRejectedValue(
			new LeasedTriggerStartRefusedError(),
		);
		registry.addTriggers.mockImplementation(async () => {
			await runFromTrigger().catch(() => {});
		});

		await expect(holder.hold(lease)).resolves.toBeUndefined();

		expect(lease.ready).not.toHaveBeenCalled();
		expectOwnNodeDisarmed();
	});

	it('disarms and rethrows when ready rejects after arming', async () => {
		lease.ready.mockRejectedValue(new Error('lease ended'));

		await expect(holder.hold(lease)).rejects.toThrow('lease ended');

		expect(registry.addTriggers).toHaveBeenCalledTimes(1);
		expectOwnNodeDisarmed();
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
});
