import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import {
	createWorkflowWithHistory,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowPublishedVersionRepository, WorkflowTriggerRegistrationRepository } from '@n8n/db';
import type { WorkflowEntity } from '@n8n/db';
import { Container } from '@n8n/di';
import type { Lease } from '@n8n/leases';
import { LeasedTriggerRegistry } from 'n8n-core';
import { NodeConnectionTypes } from 'n8n-workflow';
import type {
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	ITriggerFunctions,
	ITriggerResponse,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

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

const emitters = new Map<string, (items: INodeExecutionData[][]) => void>();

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
		emitters.set(this.getNode().id, (items) => this.emit(items));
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
	const held: { abort: AbortController; done: Promise<void> }[] = [];

	let owner: Awaited<ReturnType<typeof createOwner>>;
	let holder: WorkflowTriggerLeaseHolder;
	let registrar: LeaseTriggerRegistrar;
	let registry: LeasedTriggerRegistry;
	let repository: WorkflowTriggerRegistrationRepository;

	const publishedWorkflow = async (nodes: INode[], settings: WorkflowEntity['settings'] = {}) => {
		const workflow = await createWorkflowWithHistory({ nodes, connections: {}, settings }, owner);
		await setActiveVersion(workflow.id, workflow.versionId);
		await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
			workflow.id,
			workflow.versionId,
		);
		return workflow;
	};

	const republish = async (workflow: WorkflowEntity) => {
		const version = await createWorkflowHistoryItem(workflow.id, {
			nodes: workflow.nodes,
			connections: workflow.connections,
			settings: workflow.settings,
		});
		await setActiveVersion(workflow.id, version.versionId);
		await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
			workflow.id,
			version.versionId,
		);
		return version.versionId;
	};

	const startHold = async (workflowId: string, nodeId: string) => {
		const [row] = (await repository.findByWorkflowIds([workflowId])).filter(
			(candidate) => candidate.nodeId === nodeId,
		);
		const abort = new AbortController();
		const ready = vi.fn().mockResolvedValue(undefined);
		const lease: Lease<LeaseTransaction, 'workflow-trigger'> = {
			kind: 'workflow-trigger',
			...workflowTriggerLeaseSpec(row),
			group: undefined,
			fencingToken: 1,
			signal: abort.signal,
			ready,
			isHeld: async () => true,
		};
		const done = holder.hold(lease);
		held.push({ abort, done });
		await vi.waitFor(() => expect(ready).toHaveBeenCalled());
		return { abort, done };
	};

	beforeAll(async () => {
		await testDb.init();
		owner = await createOwner();
		mockInstance(Telemetry);
		await initNodeTypes({ [NODE_TYPE]: { type: new TestLeasedTriggerNode(), sourcePath: '' } });
		Container.set(DurableLeaseService, mock<DurableLeaseService>());
		const policy = mockInstance(LeasedTriggerPolicy);
		policy.isLeased.mockReturnValue(true);
		Container.get(EngineDataPlaneProxyService).registerProvider({
			startExecution,
			getExecution: vi.fn(),
			getExecutionProgress: vi.fn(),
			searchExecutions: vi.fn(),
			findLatestExecution: vi.fn(),
			cancelExecution: vi.fn(),
			locateResume: vi.fn(),
			resolveStep: vi.fn(),
			readApprovalCallback: vi.fn(),
		});
		holder = Container.get(WorkflowTriggerLeaseHolder);
		registrar = Container.get(LeaseTriggerRegistrar);
		registry = Container.get(LeasedTriggerRegistry);
		repository = Container.get(WorkflowTriggerRegistrationRepository);
	});

	beforeEach(async () => {
		vi.restoreAllMocks();
		startExecution.mockReset();
		emitters.clear();
		await testDb.truncate(['WorkflowTriggerRegistration', 'ExecutionEntity', 'WorkflowEntity']);
	});

	afterEach(async () => {
		for (const { abort } of held) abort.abort();
		await Promise.allSettled(held.map(async ({ done }) => await done));
		held.length = 0;
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	it('arms after a republish that left the node unchanged and runs the workflow on emit', async () => {
		const workflow = await publishedWorkflow([triggerNode('node-a')]);
		await registrar.register(workflow.id, [triggerNode('node-a')]);
		const republishedVersionId = await republish(workflow);
		const [row] = await repository.findByWorkflowIds([workflow.id]);
		expect(row.versionId).toBe(workflow.versionId);
		expect(republishedVersionId).not.toBe(workflow.versionId);
		const runWorkflow = vi
			.spyOn(Container.get(WorkflowExecutionService), 'runFencedWorkflow')
			.mockResolvedValue('exec-1');

		await startHold(workflow.id, 'node-a');
		emitters.get('node-a')?.([[{ json: { value: 1 } }]]);

		await vi.waitFor(() => expect(runWorkflow).toHaveBeenCalledTimes(1));
		expect(runWorkflow.mock.calls[0][1]).toEqual(
			expect.objectContaining({ id: workflow.id, versionId: republishedVersionId }),
		);
		expect(runWorkflow.mock.calls[0][2]).toEqual(expect.objectContaining({ id: 'node-a' }));
	});

	it('keeps the other leased node of the workflow armed when one hold ends', async () => {
		const workflow = await publishedWorkflow([triggerNode('node-a'), triggerNode('node-b')]);
		await registrar.register(workflow.id, [triggerNode('node-a'), triggerNode('node-b')]);
		const first = await startHold(workflow.id, 'node-a');
		await startHold(workflow.id, 'node-b');
		expect([...(registry.get(workflow.id)?.nodeIds ?? [])].sort()).toEqual(['node-a', 'node-b']);

		first.abort.abort();
		await first.done;

		expect([...(registry.get(workflow.id)?.nodeIds ?? [])]).toEqual(['node-b']);
	});

	it('starts a run on engine v2 when the armed trigger emits', async () => {
		const workflow = await publishedWorkflow([triggerNode('node-a')], { engineType: 'v2' });
		await registrar.register(workflow.id, [triggerNode('node-a')]);
		startExecution.mockResolvedValue({ executionId: 'a3c1e0f2-0000-4000-8000-000000000001' });

		await startHold(workflow.id, 'node-a');
		emitters.get('node-a')?.([[{ json: { value: 1 } }]]);

		await vi.waitFor(() => expect(startExecution).toHaveBeenCalledTimes(1));
		expect(startExecution.mock.calls[0][0]).toEqual(
			expect.objectContaining({ workflowId: workflow.id, mode: 'production' }),
		);
	});
});
