import {
	createWorkflowWithHistory,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import {
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishedVersionRepository,
	WorkflowTriggerRegistrationRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { ActiveWorkflowTriggers, ExternalSecretsProxy, InstanceSettings } from 'n8n-core';
import type { INode, INodeType, INodeTypeData } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';

import { ActiveExecutions } from '@/active-executions';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { ExecutionService } from '@/executions/execution.service';
import { ExternalHooks } from '@/external-hooks';
import { Push } from '@/push';
import { OwnershipService } from '@/services/ownership.service';
import { Telemetry } from '@/telemetry';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowPublicationReconciler } from '@/workflows/publication/workflow-publication-reconciler.service';
import { WorkflowService } from '@/workflows/workflow.service';

import { createOwner } from '../shared/db/users';
import * as utils from '../shared/utils/';

mockInstance(ActiveExecutions);
mockInstance(Push);
mockInstance(ExternalSecretsProxy);
mockInstance(ExecutionService);
mockInstance(WorkflowService);
mockInstance(OwnershipService);
mockInstance(ExternalHooks);
mockInstance(Telemetry);

let reconciler: WorkflowPublicationReconciler;
let consumer: WorkflowPublicationOutboxConsumer;
let activeWorkflowTriggers: ActiveWorkflowTriggers;
let publishedVersionRepository: WorkflowPublishedVersionRepository;
let registrationRepository: WorkflowTriggerRegistrationRepository;
let triggerStatusRepository: WorkflowPublicationTriggerStatusRepository;
let originalUseWorkflowPublicationService: boolean;

const LISTED_TRIGGER_TYPE = 'n8n-nodes-base.listedTestTrigger';

class ListedTestTrigger implements INodeType {
	description = {
		displayName: 'Listed Test Trigger',
		name: 'listedTestTrigger',
		group: ['trigger'],
		version: 1,
		description: 'Test trigger',
		defaults: { name: 'Listed Test Trigger' },
		inputs: [],
		outputs: ['main'],
		properties: [],
	} as INodeType['description'];

	async trigger() {
		return { closeFunction: async () => {} };
	}
}

const listedNode: INode = {
	id: 'node-listed',
	name: 'Listed Test Trigger',
	type: LISTED_TRIGGER_TYPE,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

beforeAll(async () => {
	await testDb.init();

	const nodes: INodeTypeData = {
		[LISTED_TRIGGER_TYPE]: { type: new ListedTestTrigger(), sourcePath: '' },
	};
	await utils.initNodeTypes(nodes);

	Container.get(InstanceSettings).markAsLeader();
	const workflowsConfig = Container.get(WorkflowsConfig);
	originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;
	workflowsConfig.useWorkflowPublicationService = true;
	workflowsConfig.leasedTriggerNodeTypes = [{ nodeType: LISTED_TRIGGER_TYPE, minVersion: 1 }];

	reconciler = Container.get(WorkflowPublicationReconciler);
	consumer = Container.get(WorkflowPublicationOutboxConsumer);
	activeWorkflowTriggers = Container.get(ActiveWorkflowTriggers);
	publishedVersionRepository = Container.get(WorkflowPublishedVersionRepository);
	registrationRepository = Container.get(WorkflowTriggerRegistrationRepository);
	triggerStatusRepository = Container.get(WorkflowPublicationTriggerStatusRepository);
});

afterEach(async () => {
	consumer.stopPolling();
	await Container.get(ActiveWorkflowManager).removeAll();
	await testDb.truncate([
		'WorkflowTriggerRegistration',
		'WorkflowPublishedVersion',
		'WorkflowPublicationOutbox',
		'WorkflowPublicationTriggerStatus',
		'WorkflowPublicationRetryState',
		'WorkflowPublishHistory',
		'WorkflowEntity',
		'WorkflowHistory',
	]);
});

afterAll(async () => {
	Container.get(WorkflowsConfig).useWorkflowPublicationService =
		originalUseWorkflowPublicationService;
	await testDb.terminate();
});

const seedRegistrations = async (
	workflowId: string,
	versionId: string,
	nodeIds: string[],
): Promise<void> => {
	await registrationRepository.upsertRegistrations(
		workflowId,
		versionId,
		nodeIds.map((nodeId) => ({ nodeId, registrationId: randomUUID() })),
		{},
	);
};

describe('registrations left by an earlier process, with no registrar set (integration)', () => {
	test('moves a trigger to the leader when no registrar is set', async () => {
		const owner = await createOwner();
		const workflow = await createWorkflowWithHistory({ active: true, nodes: [listedNode] }, owner);
		await setActiveVersion(workflow.id, workflow.versionId);
		await publishedVersionRepository.setPublishedVersion(workflow.id, workflow.versionId);
		await seedRegistrations(workflow.id, workflow.versionId, [listedNode.id]);
		await triggerStatusRepository.replaceForWorkflow(workflow.id, [
			{
				nodeId: listedNode.id,
				versionId: workflow.versionId,
				status: 'activated',
				triggerKind: 'persisted',
				errorMessage: null,
			},
		]);

		await reconciler.reconcile('startup');

		expect(activeWorkflowTriggers.get(workflow.id)?.has(listedNode.id) ?? false).toBe(true);
		expect(await registrationRepository.findNodeIds(workflow.id)).toEqual([]);
	});

	test('deletes the leftover registration of an unpublished workflow', async () => {
		const owner = await createOwner();
		const workflow = await createWorkflowWithHistory({ active: false, nodes: [listedNode] }, owner);
		await seedRegistrations(workflow.id, workflow.versionId, [listedNode.id]);

		await reconciler.reconcile('startup');

		expect(await registrationRepository.findNodeIds(workflow.id)).toEqual([]);
		expect(activeWorkflowTriggers.get(workflow.id)).toBeUndefined();
	});

	test('finds uncovered registrations on every page', async () => {
		const owner = await createOwner();
		const first = await createWorkflowWithHistory(
			{ id: 'workflow-a', active: false, nodes: [listedNode] },
			owner,
		);
		const last = await createWorkflowWithHistory(
			{ id: 'workflow-b', active: false, nodes: [listedNode] },
			owner,
		);
		const firstPageNodeIds = Array.from({ length: 500 }, (_, index) => `node-${index}`);
		await seedRegistrations(first.id, first.versionId, firstPageNodeIds);
		await seedRegistrations(last.id, last.versionId, [listedNode.id]);

		await reconciler.reconcile('startup');

		expect(await registrationRepository.pageAfter(undefined, 1)).toEqual([]);
	});
});
