import {
	createWorkflowWithHistory,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import {
	WorkflowPublicationOutboxRepository,
	WorkflowPublishedVersionRepository,
	WorkflowTriggerRegistrationRepository,
	type WorkflowTriggerRegistrationRow,
} from '@n8n/db';
import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { Container } from '@n8n/di';
import { ActiveWorkflowTriggers, ExternalSecretsProxy, InstanceSettings } from 'n8n-core';
import type { INode, INodeType, INodeTypeData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { ExecutionService } from '@/executions/execution.service';
import { ExternalHooks } from '@/external-hooks';
import { Push } from '@/push';
import { OwnershipService } from '@/services/ownership.service';
import { Telemetry } from '@/telemetry';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowPublicationReconciler } from '@/workflows/publication/workflow-publication-reconciler.service';
import { LeasedTriggerWiring } from '@/workflows/triggers/leased-trigger-wiring';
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

const abortSignal = new AbortController().signal;

let consumer: WorkflowPublicationOutboxConsumer;
let reconciler: WorkflowPublicationReconciler;
let activeWorkflowManager: ActiveWorkflowManager;
let activeWorkflowTriggers: ActiveWorkflowTriggers;
let outboxRepository: WorkflowPublicationOutboxRepository;
let publishedVersionRepository: WorkflowPublishedVersionRepository;
let registrationRepository: WorkflowTriggerRegistrationRepository;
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
	workflowsConfig.leasedTriggerNodeTypes = [];

	const leaseService = mock<DurableLeaseService>();
	leaseService.registerKind.mockResolvedValue(undefined);
	Container.set(DurableLeaseService, leaseService);
	Container.get(LeasedTriggerWiring).useLeaseRegistrar();
	Container.get(LeasedTriggerWiring).registerLeaseKind();

	consumer = Container.get(WorkflowPublicationOutboxConsumer);
	reconciler = Container.get(WorkflowPublicationReconciler);
	activeWorkflowManager = Container.get(ActiveWorkflowManager);
	activeWorkflowTriggers = Container.get(ActiveWorkflowTriggers);
	outboxRepository = Container.get(WorkflowPublicationOutboxRepository);
	publishedVersionRepository = Container.get(WorkflowPublishedVersionRepository);
	registrationRepository = Container.get(WorkflowTriggerRegistrationRepository);
});

afterEach(async () => {
	consumer.stopPolling();
	vi.restoreAllMocks();
	Container.get(WorkflowsConfig).leasedTriggerNodeTypes = [];
	await activeWorkflowManager.removeAll();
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

const listedNode: INode = {
	id: 'node-listed',
	name: 'Listed Test Trigger',
	type: LISTED_TRIGGER_TYPE,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
};

const publish = async () => {
	const owner = await createOwner();
	const workflow = await createWorkflowWithHistory({ active: true, nodes: [listedNode] }, owner);
	await setActiveVersion(workflow.id, workflow.versionId);
	await publishedVersionRepository.setPublishedVersion(workflow.id, workflow.versionId, null);

	await outboxRepository.enqueue(workflow.id, workflow.versionId, 'publish');
	const record = await outboxRepository.claimNextPendingRecord();
	await consumer.processRecord(record!, abortSignal);
	return workflow;
};

const restartWithLeasedTypes = async (nodeTypes: string[]): Promise<void> => {
	await activeWorkflowManager.removeAll();
	Container.get(WorkflowsConfig).leasedTriggerNodeTypes = nodeTypes.map((nodeType) => ({
		nodeType,
		minVersion: 1,
	}));
};

const findRegistrations = async (workflowId: string): Promise<WorkflowTriggerRegistrationRow[]> =>
	await registrationRepository.findByPositions([{ workflowId, nodeId: listedNode.id }]);

const isRunByLeader = (workflowId: string): boolean =>
	activeWorkflowTriggers.get(workflowId)?.has(listedNode.id) ?? false;

describe('publishing a leasable trigger type with the durable-leases module active (integration)', () => {
	test('arms the trigger on the leader and creates no registration row when the type is not listed', async () => {
		const workflow = await publish();

		expect(activeWorkflowTriggers.get(workflow.id)?.has(listedNode.id)).toBe(true);
		expect(
			await registrationRepository.findByPositions([
				{ workflowId: workflow.id, nodeId: listedNode.id },
			]),
		).toEqual([]);
	});

	test('registers a lease row and does not arm the trigger on the leader when the type is listed', async () => {
		Container.get(WorkflowsConfig).leasedTriggerNodeTypes = [
			{ nodeType: LISTED_TRIGGER_TYPE, minVersion: 1 },
		];

		const workflow = await publish();

		expect(activeWorkflowTriggers.get(workflow.id)?.has(listedNode.id) ?? false).toBe(false);
		expect(
			await registrationRepository.findByPositions([
				{ workflowId: workflow.id, nodeId: listedNode.id },
			]),
		).toHaveLength(1);
	});
});

describe('a restart after the leased trigger types changed (integration)', () => {
	test('moves a leader-run trigger to the registrar after its type is added to the list', async () => {
		const workflow = await publish();

		await restartWithLeasedTypes([LISTED_TRIGGER_TYPE]);
		await reconciler.reconcile('startup');

		expect(await findRegistrations(workflow.id)).toHaveLength(1);
		expect(isRunByLeader(workflow.id)).toBe(false);
	});

	test('keeps the registration of a trigger that is still listed', async () => {
		Container.get(WorkflowsConfig).leasedTriggerNodeTypes = [
			{ nodeType: LISTED_TRIGGER_TYPE, minVersion: 1 },
		];
		const workflow = await publish();
		const [registration] = await findRegistrations(workflow.id);
		const enqueue = vi.spyOn(outboxRepository, 'enqueueByWorkflowIds');

		await restartWithLeasedTypes([LISTED_TRIGGER_TYPE]);
		await reconciler.reconcile('startup');

		expect(await findRegistrations(workflow.id)).toMatchObject([
			{ registrationId: registration.registrationId },
		]);
		expect(enqueue).not.toHaveBeenCalled();
	});

	test('moves a trigger to the leader after its type leaves the list', async () => {
		Container.get(WorkflowsConfig).leasedTriggerNodeTypes = [
			{ nodeType: LISTED_TRIGGER_TYPE, minVersion: 1 },
		];
		const workflow = await publish();

		await restartWithLeasedTypes([]);
		await reconciler.reconcile('startup');

		expect(isRunByLeader(workflow.id)).toBe(true);
		expect(await findRegistrations(workflow.id)).toEqual([]);
	});

	test('moves the trigger on the next pass when the enqueue fails', async () => {
		Container.get(WorkflowsConfig).leasedTriggerNodeTypes = [
			{ nodeType: LISTED_TRIGGER_TYPE, minVersion: 1 },
		];
		const workflow = await publish();
		vi.spyOn(outboxRepository, 'enqueueByWorkflowIds').mockRejectedValueOnce(
			new Error('Database unavailable'),
		);

		await restartWithLeasedTypes([]);
		await reconciler.reconcile('startup');

		expect(await findRegistrations(workflow.id)).toHaveLength(1);

		await reconciler.reconcile('reconcile');

		expect(isRunByLeader(workflow.id)).toBe(true);
	});
});
