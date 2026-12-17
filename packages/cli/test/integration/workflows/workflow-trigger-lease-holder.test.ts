import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import type { LeaseTransaction } from '@n8n/backend-module-durable-leases';
import {
	createWorkflowWithHistory,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowPublishedVersionRepository, WorkflowTriggerRegistrationRepository } from '@n8n/db';
import { Container } from '@n8n/di';
import type { Lease } from '@n8n/leases';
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
	let owner: Awaited<ReturnType<typeof createOwner>>;

	const publish = async (workflowId: string, versionId: string) => {
		await setActiveVersion(workflowId, versionId);
		await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
			workflowId,
			versionId,
		);
	};

	beforeAll(async () => {
		await testDb.init();
		owner = await createOwner();
		mockInstance(Telemetry);
		await initNodeTypes({ [NODE_TYPE]: { type: new TestLeasedTriggerNode(), sourcePath: '' } });
		Container.set(DurableLeaseService, mock<DurableLeaseService>());
		mockInstance(LeasedTriggerPolicy).isLeased.mockReturnValue(true);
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
		const [row] = await Container.get(WorkflowTriggerRegistrationRepository).findByWorkflowIds([
			workflow.id,
		]);
		expect(row.versionId).toBe(workflow.versionId);
		expect(republishedVersionId).not.toBe(workflow.versionId);
		const runWorkflow = vi
			.spyOn(Container.get(WorkflowExecutionService), 'runFencedWorkflow')
			.mockResolvedValue('exec-1');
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
	});
});
