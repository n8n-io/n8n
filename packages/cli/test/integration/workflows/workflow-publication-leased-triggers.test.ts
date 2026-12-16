import { ModuleRegistry } from '@n8n/backend-common';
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
} from '@n8n/db';
import { DurableLeaseService } from '@n8n/backend-module-durable-leases';
import { Container } from '@n8n/di';
import { ActiveWorkflowTriggers, ExternalSecretsProxy, InstanceSettings } from 'n8n-core';
import { ScheduleTrigger } from 'n8n-nodes-base/nodes/Schedule/ScheduleTrigger.node';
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
import { LeaseTriggerRegistrar } from '@/workflows/triggers/lease-trigger-registrar';
import { WorkflowTriggerActivator } from '@/workflows/triggers/workflow-trigger-activator';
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

const scheduleNode = (suffix: string): INode => ({
	id: `node-${suffix}`,
	name: `Schedule ${suffix}`,
	type: 'n8n-nodes-base.scheduleTrigger',
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

beforeAll(async () => {
	await testDb.init();

	const nodes: INodeTypeData = {
		'n8n-nodes-base.scheduleTrigger': { type: new ScheduleTrigger(), sourcePath: '' },
		[LISTED_TRIGGER_TYPE]: { type: new ListedTestTrigger(), sourcePath: '' },
	};
	await utils.initNodeTypes(nodes);

	Container.get(InstanceSettings).markAsLeader();
	const workflowsConfig = Container.get(WorkflowsConfig);
	originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;
	workflowsConfig.useWorkflowPublicationService = true;
	workflowsConfig.leasedTriggerNodeTypes = [];

	Container.set(DurableLeaseService, mock<DurableLeaseService>());
	Container.get(WorkflowTriggerActivator).setAsyncTriggerRegistrar(
		Container.get(LeaseTriggerRegistrar),
	);

	consumer = Container.get(WorkflowPublicationOutboxConsumer);
	activeWorkflowManager = Container.get(ActiveWorkflowManager);
	activeWorkflowTriggers = Container.get(ActiveWorkflowTriggers);
	outboxRepository = Container.get(WorkflowPublicationOutboxRepository);
	publishedVersionRepository = Container.get(WorkflowPublishedVersionRepository);
	registrationRepository = Container.get(WorkflowTriggerRegistrationRepository);
});

afterEach(async () => {
	vi.restoreAllMocks();
	Container.get(WorkflowsConfig).leasedTriggerNodeTypes = [];
	await activeWorkflowManager.removeAll();
	await testDb.truncate([
		'WorkflowTriggerRegistration',
		'WorkflowPublishedVersion',
		'WorkflowPublicationOutbox',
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

describe('publishing with the lease registrar set and no leased trigger types (integration)', () => {
	test('arms the trigger on the leader and creates no trigger registration row', async () => {
		const owner = await createOwner();
		const trigger = scheduleNode('only');
		const workflow = await createWorkflowWithHistory({ active: true, nodes: [trigger] }, owner);
		await setActiveVersion(workflow.id, workflow.versionId);
		await publishedVersionRepository.setPublishedVersion(workflow.id, workflow.versionId);

		await outboxRepository.enqueue(workflow.id, workflow.versionId, 'publish');
		const record = await outboxRepository.claimNextPendingRecord();
		await consumer.processRecord(record!, abortSignal);

		expect(activeWorkflowTriggers.get(workflow.id)?.has(trigger.id)).toBe(true);
		expect(
			await registrationRepository.findByPositions([
				{ workflowId: workflow.id, nodeId: trigger.id },
			]),
		).toEqual([]);
	});
});

describe('publishing with the lease registrar set and a listed leased trigger type (integration)', () => {
	test('registers the trigger as a lease row and does not arm it on the leader', async () => {
		vi.spyOn(Container.get(ModuleRegistry), 'isActive').mockImplementation(
			(name) => name === 'durable-leases',
		);
		Container.get(WorkflowsConfig).leasedTriggerNodeTypes = [
			{ nodeType: LISTED_TRIGGER_TYPE, minVersion: 1 },
		];
		const owner = await createOwner();
		const trigger: INode = {
			id: 'node-listed',
			name: 'Listed Test Trigger',
			type: LISTED_TRIGGER_TYPE,
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		};
		const workflow = await createWorkflowWithHistory({ active: true, nodes: [trigger] }, owner);
		await setActiveVersion(workflow.id, workflow.versionId);
		await publishedVersionRepository.setPublishedVersion(workflow.id, workflow.versionId);

		await outboxRepository.enqueue(workflow.id, workflow.versionId, 'publish');
		const record = await outboxRepository.claimNextPendingRecord();
		await consumer.processRecord(record!, abortSignal);

		expect(activeWorkflowTriggers.get(workflow.id)?.has(trigger.id) ?? false).toBe(false);
		const rows = await registrationRepository.findByPositions([
			{ workflowId: workflow.id, nodeId: trigger.id },
		]);
		expect(rows).toHaveLength(1);
	});
});
