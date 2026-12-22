import { CacheService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflowWithHistory,
	mockInstance,
	randomCredentialPayload,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import type { Project, WorkflowEntity } from '@n8n/db';
import {
	SharedWorkflowRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
} from '@n8n/db';
import { Container } from '@n8n/di';
import { ActiveWorkflowTriggers, ExternalSecretsProxy, InstanceSettings } from 'n8n-core';
import { ScheduleTrigger } from 'n8n-nodes-base/nodes/Schedule/ScheduleTrigger.node';
import { NodeConnectionTypes } from 'n8n-workflow';
import type { INode, INodeType, INodeTypeData } from 'n8n-workflow';
import { v4 as uuid } from 'uuid';

import { ActiveExecutions } from '@/active-executions';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { ExecutionService } from '@/executions/execution.service';
import { ExternalHooks } from '@/external-hooks';
import { Push } from '@/push';
import { Telemetry } from '@/telemetry';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowService } from '@/workflows/workflow.service';

import { saveCredential } from '../shared/db/credentials';
import { createWorkflowHistoryItem } from '../shared/db/workflow-history';
import * as utils from '../shared/utils/';

mockInstance(ActiveExecutions);
mockInstance(Push);
mockInstance(ExternalSecretsProxy);
mockInstance(ExecutionService);
mockInstance(WorkflowService);
mockInstance(ExternalHooks);
mockInstance(Telemetry);

const OWNER_CACHE = 'workflow-project';

const abortSignal = new AbortController().signal;

let consumer: WorkflowPublicationOutboxConsumer;
let outboxRepository: WorkflowPublicationOutboxRepository;
let publishedVersionRepository: WorkflowPublishedVersionRepository;
let cacheService: CacheService;
let activeWorkflowTriggers: ActiveWorkflowTriggers;
let originalUseWorkflowPublicationService: boolean;

const CREDENTIALED_NODE_TYPE = 'n8n-nodes-base.credentialedNode';

const credentialedNode: INodeType = {
	description: {
		displayName: 'Credentialed Node',
		name: 'credentialedNode',
		group: ['transform'],
		version: 1,
		description: 'Uses a credential',
		defaults: { name: 'Credentialed Node' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'githubApi', required: true }],
		properties: [],
	},
};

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
		[CREDENTIALED_NODE_TYPE]: { type: credentialedNode, sourcePath: '' },
	};
	await utils.initNodeTypes(nodes);
	await utils.initCredentialsTypes();

	Container.get(InstanceSettings).markAsLeader();
	const workflowsConfig = Container.get(WorkflowsConfig);
	originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;
	workflowsConfig.useWorkflowPublicationService = true;

	consumer = Container.get(WorkflowPublicationOutboxConsumer);
	outboxRepository = Container.get(WorkflowPublicationOutboxRepository);
	publishedVersionRepository = Container.get(WorkflowPublishedVersionRepository);
	cacheService = Container.get(CacheService);
	activeWorkflowTriggers = Container.get(ActiveWorkflowTriggers);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await Container.get(ActiveWorkflowManager).removeAll();
	await cacheService.delete(OWNER_CACHE);
	await testDb.truncate([
		'WorkflowPublishedVersion',
		'WorkflowPublicationRetryState',
		'WorkflowPublicationOutbox',
		'WorkflowPublicationTriggerStatus',
		'WorkflowPublishHistory',
		'WorkflowEntity',
		'WorkflowHistory',
		'SharedCredentials',
		'CredentialsEntity',
	]);
});

afterAll(async () => {
	Container.get(WorkflowsConfig).useWorkflowPublicationService =
		originalUseWorkflowPublicationService;
	await testDb.terminate();
});

/** A cache entry that names `project` as the owner, as a late write-back leaves it. */
async function cacheOwner(workflowId: string, project: Project): Promise<void> {
	await cacheService.setHash(OWNER_CACHE, { [workflowId]: { ...project } });
}

/** The cache answers each owner delete with success and keeps the entry. */
function keepOwnerCacheEntries(): void {
	const deleteFromHash = cacheService.deleteFromHash.bind(cacheService);
	vi.spyOn(cacheService, 'deleteFromHash').mockImplementation(async (key, field) => {
		if (key !== OWNER_CACHE) await deleteFromHash(key, field);
	});
}

/** The cache answers each owner delete with an error. */
function failOwnerCacheDeletes(): void {
	const deleteFromHash = cacheService.deleteFromHash.bind(cacheService);
	vi.spyOn(cacheService, 'deleteFromHash').mockImplementation(async (key, field) => {
		if (key === OWNER_CACHE) throw new Error('cache unavailable');
		await deleteFromHash(key, field);
	});
}

/** The project of each `getBase` call made from now on. */
function recordGetBaseProjects(): () => (string | undefined)[] {
	const getBase = vi.spyOn(WorkflowExecuteAdditionalData, 'getBase');
	return () => getBase.mock.calls.map(([options]) => options?.projectId);
}

async function publishedWorkflowIn(project: Project, publishedProjectId: string | null) {
	const workflow = await createWorkflowWithHistory(
		{ active: true, nodes: [scheduleNode('old')] },
		project,
	);
	await setActiveVersion(workflow.id, workflow.versionId);
	await publishedVersionRepository.setPublishedVersion(
		workflow.id,
		workflow.versionId,
		publishedProjectId,
	);
	return workflow;
}

async function addVersion(workflow: WorkflowEntity, nodes: INode[]): Promise<string> {
	const versionId = uuid();
	await createWorkflowHistoryItem(workflow.id, { versionId, nodes, connections: {} });
	await setActiveVersion(workflow.id, versionId);
	return versionId;
}

async function unpublish(workflow: WorkflowEntity): Promise<void> {
	await Container.get(WorkflowRepository).update({ id: workflow.id }, { activeVersionId: null });
}

async function apply(workflowId: string, versionId: string): Promise<number> {
	await outboxRepository.enqueue(workflowId, versionId, 'publish');
	const record = await outboxRepository.claimNextPendingRecord();
	await consumer.processRecord(record!, abortSignal);
	return record!.id;
}

function isRegistered(workflowId: string, nodeId: string): boolean {
	return activeWorkflowTriggers.get(workflowId)?.has(nodeId) ?? false;
}

async function statusOf(recordId: number) {
	const { status, errorMessage } = await outboxRepository.findOneByOrFail({ id: recordId });
	return { status, errorMessage };
}

describe('owner project on the leader (integration)', () => {
	test('the leader checks the credentials as the owner in the database when the cache holds another project', async () => {
		const cachedProject = await createTeamProject();
		const ownerProject = await createTeamProject();
		const credential = await saveCredential(randomCredentialPayload(), {
			project: cachedProject,
			role: 'credential:owner',
		});
		const workflow = await createWorkflowWithHistory(
			{
				active: true,
				nodes: [
					scheduleNode('only'),
					{
						id: 'credentialed-node',
						name: 'Credentialed Node',
						type: CREDENTIALED_NODE_TYPE,
						typeVersion: 1,
						position: [0, 0],
						parameters: {},
						credentials: { githubApi: { id: credential.id, name: credential.name } },
					},
				],
			},
			ownerProject,
		);
		await setActiveVersion(workflow.id, workflow.versionId);
		await cacheOwner(workflow.id, cachedProject);
		keepOwnerCacheEntries();

		const recordId = await apply(workflow.id, workflow.versionId);

		expect(await statusOf(recordId)).toEqual({
			status: 'failed',
			errorMessage: 'Node "Credentialed Node" does not have access to the credential',
		});
	});

	test('a publish while two owner rows exist arms as the old owner', async () => {
		const firstProject = await createTeamProject();
		const secondProject = await createTeamProject();
		const workflow = await publishedWorkflowIn(firstProject, firstProject.id);
		const sharedWorkflowRepository = Container.get(SharedWorkflowRepository);
		await sharedWorkflowRepository.insert({
			workflowId: workflow.id,
			projectId: secondProject.id,
			role: 'workflow:owner',
		});
		const [, higherId] = await sharedWorkflowRepository.findOwnerProjectIds(workflow.id);
		await publishedVersionRepository.update(
			{ workflowId: workflow.id },
			{ publishedProjectId: higherId },
		);
		const versionId = await addVersion(workflow, [scheduleNode('new')]);
		const getBaseProjects = recordGetBaseProjects();

		await apply(workflow.id, versionId);

		expect(new Set(getBaseProjects())).toEqual(new Set([higherId]));
	});

	test('a publish record completes when the owner cache delete fails', async () => {
		const ownerProject = await createTeamProject();
		const workflow = await createWorkflowWithHistory(
			{ active: true, nodes: [scheduleNode('only')] },
			ownerProject,
		);
		await setActiveVersion(workflow.id, workflow.versionId);
		failOwnerCacheDeletes();

		const recordId = await apply(workflow.id, workflow.versionId);
		const { status } = await statusOf(recordId);

		expect({ status, registered: isRegistered(workflow.id, 'node-only') }).toEqual({
			status: 'completed',
			registered: true,
		});
	});

	test('an unpublish record removes the mapping when the owner cache delete fails', async () => {
		const ownerProject = await createTeamProject();
		const workflow = await publishedWorkflowIn(ownerProject, ownerProject.id);
		await Container.get(ActiveWorkflowManager).add(workflow.id, 'activate');
		await unpublish(workflow);
		failOwnerCacheDeletes();
		expect(isRegistered(workflow.id, 'node-old')).toBe(true);

		const recordId = await apply(workflow.id, workflow.versionId);
		const { status } = await statusOf(recordId);
		const mapping = await publishedVersionRepository.findOneBy({ workflowId: workflow.id });

		expect({
			registered: isRegistered(workflow.id, 'node-old'),
			mappingPresent: mapping !== null,
			status,
		}).toEqual({ registered: false, mappingPresent: false, status: 'completed' });
	});

	test('an unpublish after an owner change removes the triggers as the column project', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await publishedWorkflowIn(newOwner, oldOwner.id);
		await unpublish(workflow);
		const getBaseProjects = recordGetBaseProjects();

		await apply(workflow.id, workflow.versionId);

		expect(getBaseProjects()).toEqual([oldOwner.id]);
	});

	test('an empty column removes as the owner', async () => {
		const ownerProject = await createTeamProject();
		const workflow = await publishedWorkflowIn(ownerProject, null);
		await unpublish(workflow);
		const getBaseProjects = recordGetBaseProjects();

		await apply(workflow.id, workflow.versionId);

		expect(getBaseProjects()).toEqual([ownerProject.id]);
	});

	test('an unpublish of a workflow whose owner row is gone removes its triggers and the mapping', async () => {
		const ownerProject = await createTeamProject();
		const workflow = await publishedWorkflowIn(ownerProject, ownerProject.id);
		await Container.get(ActiveWorkflowManager).add(workflow.id, 'activate');
		await Container.get(SharedWorkflowRepository).delete({
			workflowId: workflow.id,
			role: 'workflow:owner',
		});
		await unpublish(workflow);
		expect(isRegistered(workflow.id, 'node-old')).toBe(true);

		const recordId = await apply(workflow.id, workflow.versionId);
		const { status } = await statusOf(recordId);
		const mapping = await publishedVersionRepository.findOneBy({ workflowId: workflow.id });

		expect({
			registered: isRegistered(workflow.id, 'node-old'),
			mappingPresent: mapping !== null,
			status,
		}).toEqual({ registered: false, mappingPresent: false, status: 'completed' });
	});
});
