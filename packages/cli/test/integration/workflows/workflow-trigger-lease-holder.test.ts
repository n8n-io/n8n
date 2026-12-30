import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import {
	createWorkflowWithHistory,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import {
	ExecutionRepository,
	WorkflowPublishedVersionRepository,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import type { Lease } from '@n8n/leases';
import type { IDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { sleep } from '@n8n/utils/sleep';
import { NodeConnectionTypes } from 'n8n-workflow';
import type {
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	IRun,
	ITriggerFunctions,
	ITriggerResponse,
	IWorkflowSettings,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { LeasedTriggerStartRefusedError } from '@/errors/leased-trigger-start-refused.error';
import { EngineDataPlaneProxyService } from '@/services/engine-data-plane-proxy.service';
import { Telemetry } from '@/telemetry';
import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import { LeasedTriggerPolicy } from '@/workflows/triggers/leased-trigger-policy';
import { WorkflowTriggerLeaseHolder } from '@/workflows/triggers/workflow-trigger-lease-holder';
import { workflowTriggerLeaseSpec } from '@/workflows/triggers/workflow-trigger-lease-kind';
import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';

import { createWorkflowHistoryItem } from '../shared/db/workflow-history';
import { createOwner } from '../shared/db/users';
import { initNodeTypes } from '../shared/utils';

const NODE_TYPE = 'n8n-nodes-base.testLeasedTrigger';

type TestEmit = (
	items: INodeExecutionData[][],
	donePromise?: IDeferredPromise<IRun>,
	startPromise?: IDeferredPromise<void>,
) => void;

const emitters = new Map<string, TestEmit>();

const outcomeOf = async (promise: Promise<unknown>, waitMs = 2_000): Promise<unknown> =>
	await Promise.race([
		promise.then(
			() => 'resolved',
			(error: unknown) => error,
		),
		sleep(waitMs).then(() => 'pending'),
	]);

class TestLeasedTriggerNode implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Test Leased Trigger',
		name: 'testLeasedTrigger',
		group: ['trigger'],
		version: 1,
		description: '',
		defaults: {},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		properties: [],
	};

	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		emitters.set(this.getNode().id, (items, donePromise, startPromise) =>
			this.emit(items, undefined, donePromise, undefined, startPromise),
		);
		return {
			closeFunction: async () => {
				emitters.delete(this.getNode().id);
			},
		};
	}
}

const triggerNode = (id: string): INode => ({
	id,
	name: id,
	type: NODE_TYPE,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

describe('WorkflowTriggerLeaseHolder', () => {
	const startExecution = vi.fn();
	let owner: Awaited<ReturnType<typeof createOwner>>;

	const leaseFor = async (workflowId: string, { isHeld = true } = {}) => {
		const [row] = await Container.get(WorkflowTriggerRegistrationRepository).findByWorkflowIds([
			workflowId,
		]);
		const abort = new AbortController();
		const ready = vi.fn().mockResolvedValue(undefined);
		const lease: Lease<LeaseTransaction, 'workflow-trigger'> = {
			kind: 'workflow-trigger',
			...workflowTriggerLeaseSpec(row),
			group: undefined,
			fencingToken: 1,
			signal: abort.signal,
			ready,
			isHeld: async () => isHeld,
		};
		return { row, lease, abort, ready };
	};

	const publish = async (workflowId: string, versionId: string) => {
		await setActiveVersion(workflowId, versionId);
		await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
			workflowId,
			versionId,
		);
	};

	const holdNewTrigger = async (
		nodeId: string,
		{ settings, ...leaseOptions }: { isHeld?: boolean; settings?: IWorkflowSettings } = {},
	) => {
		const workflow = await createWorkflowWithHistory(
			{ nodes: [triggerNode(nodeId)], connections: {}, settings },
			owner,
		);
		await publish(workflow.id, workflow.versionId);
		await Container.get(LeaseTriggerRegistrar).register(workflow.id, workflow.nodes);
		const { lease, abort, ready } = await leaseFor(workflow.id, leaseOptions);

		const held = Container.get(WorkflowTriggerLeaseHolder).hold(lease);
		await vi.waitFor(() => expect(ready).toHaveBeenCalled());

		const release = async () => {
			abort.abort();
			await held;
		};
		return { workflow, release };
	};

	const executionsOf = async (workflowId: string) =>
		await Container.get(ExecutionRepository).findBy({ workflowId });

	beforeAll(async () => {
		await testDb.init();
		owner = await createOwner();
		mockInstance(Telemetry);
		await initNodeTypes({ [NODE_TYPE]: { type: new TestLeasedTriggerNode(), sourcePath: '' } });
		Container.set(DurableLeaseService, mock<DurableLeaseService>());
		mockInstance(LeasedTriggerPolicy).isLeased.mockReturnValue(true);
		Container.get(EngineDataPlaneProxyService).registerProvider({
			startExecution,
			getExecution: vi.fn(),
			getExecutionProgress: vi.fn(),
			getStepJournal: vi.fn(),
			searchExecutions: vi.fn(),
			findLatestExecution: vi.fn(),
			cancelExecution: vi.fn(),
			locateResume: vi.fn(),
			resolveStep: vi.fn(),
			readApprovalCallback: vi.fn(),
		});
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('arms after a republish that left the node unchanged and runs the workflow on emit', async () => {
		const workflow = await createWorkflowWithHistory(
			{ nodes: [triggerNode('node-a')], connections: {} },
			owner,
		);
		await publish(workflow.id, workflow.versionId);
		await Container.get(LeaseTriggerRegistrar).register(workflow.id, workflow.nodes);
		const { versionId: republishedVersionId } = await createWorkflowHistoryItem(workflow.id, {
			nodes: workflow.nodes,
			connections: workflow.connections,
		});
		await publish(workflow.id, republishedVersionId);
		const { row, lease, abort, ready } = await leaseFor(workflow.id);
		expect(row.versionId).toBe(workflow.versionId);
		expect(republishedVersionId).not.toBe(workflow.versionId);
		const runWorkflow = vi
			.spyOn(Container.get(WorkflowExecutionService), 'runFencedWorkflow')
			.mockResolvedValue('exec-1');

		const held = Container.get(WorkflowTriggerLeaseHolder).hold(lease);
		await vi.waitFor(() => expect(ready).toHaveBeenCalled());
		emitters.get('node-a')?.([[{ json: { value: 1 } }]]);

		await vi.waitFor(() => expect(runWorkflow).toHaveBeenCalledTimes(1));
		expect(runWorkflow.mock.calls[0][1]).toEqual(
			expect.objectContaining({ id: workflow.id, versionId: republishedVersionId }),
		);
		expect(runWorkflow.mock.calls[0][2]).toEqual(expect.objectContaining({ id: 'node-a' }));
		abort.abort();
		await held;
		runWorkflow.mockRestore();
	});

	it('starts a run on engine v2 when the armed trigger emits', async () => {
		const workflow = await createWorkflowWithHistory(
			{ nodes: [triggerNode('node-b')], connections: {}, settings: { engineType: 'v2' } },
			owner,
		);
		await publish(workflow.id, workflow.versionId);
		await Container.get(LeaseTriggerRegistrar).register(workflow.id, workflow.nodes);
		startExecution.mockResolvedValue({ executionId: 'a3c1e0f2-0000-4000-8000-000000000001' });
		const { lease, abort, ready } = await leaseFor(workflow.id);

		const held = Container.get(WorkflowTriggerLeaseHolder).hold(lease);
		await vi.waitFor(() => expect(ready).toHaveBeenCalled());
		emitters.get('node-b')?.([[{ json: { value: 1 } }]]);

		await vi.waitFor(() => expect(startExecution).toHaveBeenCalledTimes(1));
		expect(startExecution.mock.calls[0][0]).toEqual(
			expect.objectContaining({ workflowId: workflow.id, mode: 'production' }),
		);
		abort.abort();
		await held;
	});

	it('rejects the start and done promises of a refused start and saves no row', async () => {
		const { workflow, release } = await holdNewTrigger('node-c', { isHeld: false });
		const donePromise = createDeferredPromise<IRun>();
		const startPromise = createDeferredPromise();
		const done = outcomeOf(donePromise.promise);
		const start = outcomeOf(startPromise.promise);

		emitters.get('node-c')?.([[{ json: { value: 1 } }]], donePromise, startPromise);

		expect({
			done: await done,
			start: await start,
			rows: (await executionsOf(workflow.id)).length,
		}).toEqual({
			done: expect.any(LeasedTriggerStartRefusedError),
			start: expect.any(LeasedTriggerStartRefusedError),
			rows: 0,
		});
		await release();
	});

	it('resolves the start promise of a held start once its row is saved', async () => {
		const { workflow, release } = await holdNewTrigger('node-d');
		const startPromise = createDeferredPromise();
		const start = outcomeOf(startPromise.promise);

		emitters.get('node-d')?.([[{ json: { value: 1 } }]], undefined, startPromise);

		expect({ start: await start, rows: (await executionsOf(workflow.id)).length }).toEqual({
			start: 'resolved',
			rows: 1,
		});
		await vi.waitFor(async () => {
			const [execution] = await executionsOf(workflow.id);
			expect(execution?.stoppedAt).toBeTruthy();
		});
		await release();
	});

	it('resolves the start promise on engine v2 only after the engine accepts the start', async () => {
		const answer = createDeferredPromise<{ executionId: string }>();
		startExecution.mockClear();
		startExecution.mockReturnValueOnce(answer.promise);
		const { release } = await holdNewTrigger('node-e', { settings: { engineType: 'v2' } });
		const startPromise = createDeferredPromise();

		emitters.get('node-e')?.([[{ json: { value: 1 } }]], undefined, startPromise);
		await vi.waitFor(() => expect(startExecution).toHaveBeenCalledTimes(1));
		const beforeAnswer = await outcomeOf(startPromise.promise, 100);
		answer.resolve({ executionId: 'a3c1e0f2-0000-4000-8000-000000000002' });
		const afterAnswer = await outcomeOf(startPromise.promise);

		expect({ beforeAnswer, afterAnswer }).toEqual({
			beforeAnswer: 'pending',
			afterAnswer: 'resolved',
		});
		await release();
	});
});
