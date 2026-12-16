import {
	createTeamProject,
	createWorkflowHistory,
	createWorkflowWithHistory,
	linkUserToProject,
	mockInstance,
	randomCredentialPayload,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { Logger } from '@n8n/backend-common';
import { CacheService, EventService } from '@n8n/backend-services';
import { WorkflowsConfig } from '@n8n/config';
import type { Project, User, WorkflowEntity } from '@n8n/db';
import {
	DbConnectionOptions,
	SharedCredentialsRepository,
	SharedWorkflowRepository,
	WebhookRepository,
	WorkflowHistoryRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishHistoryRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
} from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { DataSource } from '@n8n/typeorm';
import { ActiveWorkflowTriggers, ExternalSecretsProxy, InstanceSettings } from 'n8n-core';
import type {
	IHookFunctions,
	INode,
	INodeType,
	INodeTypeData,
	ITriggerFunctions,
	ITriggerResponse,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { randomUUID } from 'node:crypto';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { TRIGGER_ACTIVATION_MAX_ATTEMPTS } from '@/constants';
import { TriggerCredentialAccessError } from '@/errors/trigger-credential-access.error';
import { ExecutionService } from '@/executions/execution.service';
import { ExternalHooks } from '@/external-hooks';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { OwnershipService } from '@/services/ownership.service';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { PublicationLifecycleHooks } from '@/workflows/publication/publication-lifecycle-hooks';
import { WorkflowPublicationNotifier } from '@/workflows/publication/workflow-publication-notifier';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowPublicationReconciler } from '@/workflows/publication/workflow-publication-reconciler.service';
import { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';

import { saveCredential } from '../shared/db/credentials';
import { createFolder } from '../shared/db/folders';
import { createMember } from '../shared/db/users';
import { createWorkflowHistoryItem } from '../shared/db/workflow-history';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';

vi.mock('@/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/constants')>()),
	WORKFLOW_REACTIVATE_INITIAL_TIMEOUT: 1,
}));

mockInstance(ActiveExecutions);
mockInstance(ExternalSecretsProxy);
mockInstance(ExecutionService);

const RECORDING_TRIGGER_TYPE = 'n8n-nodes-base.recordingTrigger';
const EXTERNAL_WEBHOOK_TYPE = 'n8n-nodes-base.externalWebhookTrigger';
const CREDENTIALED_NODE_TYPE = 'n8n-nodes-base.credentialedNode';
const OWNER_CACHE = 'workflow-project';
const FIRST_RETRY_DELAY_SECONDS = 60;
const LONG_AGO = new Date('2000-01-01T00:00:00.000Z');

const UNREACHABLE = Object.assign(new Error('connect EHOSTUNREACH 10.0.0.1:993'), {
	code: 'EHOSTUNREACH',
});

type TriggerEvent = { event: 'armed' | 'removed'; nodeId: string; projectId: string | undefined };

const fixture: {
	getBase: MockInstance<typeof WorkflowExecuteAdditionalData.getBase> | undefined;
	events: TriggerEvent[];
	externalDeletes: Array<string | undefined>;
	failuresLeft: number;
} = {
	getBase: undefined,
	events: [],
	externalDeletes: [],
	failuresLeft: 0,
};

/** The project of the latest `getBase` call, which the caller made for this start or stop. */
function latestGetBaseProject(): string | undefined {
	return fixture.getBase?.mock.calls.at(-1)?.[0]?.projectId;
}

const recordingTrigger: INodeType = {
	description: {
		displayName: 'Recording Trigger',
		name: 'recordingTrigger',
		group: ['trigger'],
		version: 1,
		description: 'Trigger that records the project of each start and stop',
		defaults: { name: 'Recording Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		properties: [],
	},
	async trigger(this: ITriggerFunctions): Promise<ITriggerResponse> {
		const { id } = this.getNode();
		if (fixture.failuresLeft > 0) {
			fixture.failuresLeft--;
			throw UNREACHABLE;
		}
		fixture.events.push({ event: 'armed', nodeId: id, projectId: latestGetBaseProject() });
		return {
			closeFunction: async () => {
				fixture.events.push({ event: 'removed', nodeId: id, projectId: latestGetBaseProject() });
			},
		};
	},
};

const externalWebhookTrigger: INodeType = {
	description: {
		displayName: 'External Webhook Trigger',
		name: 'externalWebhookTrigger',
		group: ['trigger'],
		version: 1,
		description: 'Trigger with a webhook at a third party',
		defaults: { name: 'External Webhook Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		properties: [],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'hook' }],
	},
	webhookMethods: {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				return false;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				fixture.externalDeletes.push(latestGetBaseProject());
				return true;
			},
		},
	},
	async webhook(): Promise<IWebhookResponseData> {
		return {};
	},
};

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

const triggerNode = (suffix: string): INode => ({
	id: `node-${suffix}`,
	name: `Trigger ${suffix}`,
	type: RECORDING_TRIGGER_TYPE,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
});

const externalWebhookNode = (suffix: string): INode => ({
	id: `hook-${suffix}`,
	name: `Hook ${suffix}`,
	type: EXTERNAL_WEBHOOK_TYPE,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	webhookId: `00000000-0000-4000-8000-00000000000${suffix}`,
});

/** Each registered trigger, with the project it was armed as. */
const ARMED_AS = (project: Project, nodeIds: string[]): Record<string, string> =>
	Object.fromEntries(nodeIds.map((nodeId) => [nodeId, project.id]));

const MAPPING_IN = (project: Project) => ({ present: true, publishedProjectId: project.id });

const NO_MAPPING = { present: false, publishedProjectId: null };

const PENDING_PUBLISH = (versionId: string) => ({
	status: 'pending',
	reason: 'publish',
	publishedVersionId: versionId,
});

const PENDING_TRANSFER = (versionId: string) => ({
	status: 'pending',
	reason: 'transfer',
	publishedVersionId: versionId,
});

type LifecycleHookCall = { hook: string; versionId: string | null; actorId: string | null };

const AFTER_ACTIVATE = (versionId: string, actor: User): LifecycleHookCall => ({
	hook: 'workflow.afterActivate',
	versionId,
	actorId: actor.id,
});

const AFTER_DEACTIVATE = (versionId: string, actor: User): LifecycleHookCall => ({
	hook: 'workflow.afterDeactivate',
	versionId,
	actorId: actor.id,
});

const POLICY_REFUSAL = new PolicyViolationError([
	{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Refused in the new project' },
]);

const NO_CREDENTIAL_ACCESS = new TriggerCredentialAccessError(new UserError('No access'));

const abortSignal = new AbortController().signal;

mockInstance(ExternalHooks, { hasHook: () => false });

const testServer = utils.setupTestServer({
	endpointGroups: ['workflows', 'folder', 'publicApi'],
	enabledFeatures: ['feat:sharing', 'feat:advancedPermissions', 'feat:folders'],
});

let member: User;
let authMemberAgent: SuperAgentTest;
let publisher: User;
let publisherAgent: SuperAgentTest;
let source: Project;
let target: Project;
let consumer: WorkflowPublicationOutboxConsumer;
let outboxRepository: WorkflowPublicationOutboxRepository;
let retryStateRepository: WorkflowPublicationRetryStateRepository;
let activeWorkflowTriggers: ActiveWorkflowTriggers;
let originalUseWorkflowPublicationService: boolean;

beforeAll(async () => {
	member = await createMember();
	authMemberAgent = testServer.authAgentFor(member);
	publisher = await createMember();
	publisherAgent = testServer.authAgentFor(publisher);

	const nodes: INodeTypeData = {
		[RECORDING_TRIGGER_TYPE]: { type: recordingTrigger, sourcePath: '' },
		[EXTERNAL_WEBHOOK_TYPE]: { type: externalWebhookTrigger, sourcePath: '' },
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
	retryStateRepository = Container.get(WorkflowPublicationRetryStateRepository);
	activeWorkflowTriggers = Container.get(ActiveWorkflowTriggers);
});

beforeEach(async () => {
	fixture.getBase = vi.spyOn(WorkflowExecuteAdditionalData, 'getBase');
	vi.spyOn(Container.get(WorkflowPublicationNotifier), 'requestDrain').mockImplementation(() => {});
	source = await createTeamProject('Source project', member);
	target = await createTeamProject('Target project', member);
});

afterEach(async () => {
	vi.restoreAllMocks();
	fixture.events = [];
	fixture.externalDeletes = [];
	fixture.failuresLeft = 0;
	await Container.get(ActiveWorkflowManager).removeAll();
	await Container.get(CacheService).delete(OWNER_CACHE);
	await testDb.truncate([
		'ScheduledJob',
		'WebhookEntity',
		'WorkflowPublishedVersion',
		'WorkflowPublicationRetryState',
		'WorkflowPublicationOutbox',
		'WorkflowPublicationTriggerStatus',
		'WorkflowPublishHistory',
		'WorkflowEntity',
		'SharedWorkflow',
		'WorkflowHistory',
		'Folder',
		'SharedCredentials',
		'CredentialsEntity',
	]);
});

afterAll(() => {
	Container.get(WorkflowsConfig).useWorkflowPublicationService =
		originalUseWorkflowPublicationService;
});

async function apply(workflowId: string, versionId: string): Promise<void> {
	await outboxRepository.enqueue(workflowId, versionId, 'publish');
	const record = await outboxRepository.claimNextPendingRecord();
	await consumer.processRecord(record!, abortSignal);
}

/** Applies every pending record, as the leader does after a drain request. */
async function drain(): Promise<void> {
	let record = await outboxRepository.claimNextPendingRecord();
	while (record) {
		await consumer.processRecord(record, abortSignal);
		record = await outboxRepository.claimNextPendingRecord();
	}
}

/** A workflow of `project`, published and armed there by the leader, with no outbox record left. */
async function armedWorkflowIn(
	project: Project,
	nodes: INode[],
	attributes: Partial<WorkflowEntity> = {},
): Promise<WorkflowEntity> {
	const workflow = await createWorkflowWithHistory({ active: true, nodes, ...attributes }, project);
	await setActiveVersion(workflow.id, workflow.versionId);
	await apply(workflow.id, workflow.versionId);
	await outboxRepository.delete({ workflowId: workflow.id });
	fixture.events = [];
	fixture.externalDeletes = [];
	return workflow;
}

function refusePublishIn(project: Project): void {
	const policyEnforcementService = Container.get(PolicyEnforcementService);
	vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
	vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockImplementation(
		async ({ projectId }) => {
			if (projectId === project.id) throw POLICY_REFUSAL;
			return mock<PolicyCleared<'workflowPublish'>>();
		},
	);
}

/** Adds to the version a node with a credential that only `holder` holds. */
async function addCredentialOnlyHeldBy(versionId: string, holder: Project): Promise<void> {
	const credential = await saveCredential(randomCredentialPayload(), {
		project: holder,
		role: 'credential:owner',
	});
	const node: INode = {
		id: 'credentialed-node',
		name: 'Credentialed Node',
		type: CREDENTIALED_NODE_TYPE,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		credentials: { githubApi: { id: credential.id, name: credential.name } },
	};
	const history = Container.get(WorkflowHistoryRepository);
	const { nodes } = await history.findOneByOrFail({ versionId });
	await history.update({ versionId }, { nodes: [...nodes, node] });
}

function move(workflowId: string, body: Record<string, unknown> = {}, agent = authMemberAgent) {
	return agent
		.put(`/workflows/${workflowId}/transfer`)
		.send({ destinationProjectId: target.id, ...body });
}

async function recordsOf(workflowId: string) {
	const records = await outboxRepository.find({ where: { workflowId }, order: { id: 'ASC' } });
	return records.map(({ status, reason, publishedVersionId }) => ({
		status,
		reason,
		publishedVersionId,
	}));
}

async function activeVersionIdOf(workflowId: string): Promise<string | null> {
	return (await Container.get(WorkflowRepository).findOneByOrFail({ id: workflowId }))
		.activeVersionId;
}

async function ownerProjectIdOf(workflowId: string): Promise<string> {
	return (
		await Container.get(SharedWorkflowRepository).findOneByOrFail({
			workflowId,
			role: 'workflow:owner',
		})
	).projectId;
}

async function mappingOf(workflowId: string) {
	const mapping = await Container.get(WorkflowPublishedVersionRepository).findOneBy({
		workflowId,
	});
	return { present: mapping !== null, publishedProjectId: mapping?.publishedProjectId ?? null };
}

async function triggerStatusCount(workflowId: string): Promise<number> {
	return await Container.get(WorkflowPublicationTriggerStatusRepository).countBy({ workflowId });
}

async function webhookRowCount(workflowId: string): Promise<number> {
	return await Container.get(WebhookRepository).countBy({ workflowId });
}

async function deactivatedHistoryUserIds(workflowId: string): Promise<Array<string | null>> {
	const rows = await Container.get(WorkflowPublishHistoryRepository).findBy({
		workflowId,
		event: 'deactivated',
	});
	return rows.map(({ userId }) => userId);
}

/** Each registered trigger of the workflow, with the project of its latest start. */
function armed(workflowId: string): Record<string, string | undefined> {
	const registered = activeWorkflowTriggers.getRegisteredTriggerNodeIds(workflowId);
	const armedEvents = fixture.events.filter(({ event }) => event === 'armed');
	return Object.fromEntries(
		[...registered].map((nodeId) => [
			nodeId,
			armedEvents.filter((event) => event.nodeId === nodeId).at(-1)?.projectId,
		]),
	);
}

function removedAs(): Array<string | undefined> {
	return fixture.events
		.filter(({ event }) => event === 'removed')
		.map(({ projectId }) => projectId);
}

function deactivateHookWorkflowIds(): string[] {
	return vi
		.mocked(Container.get(ExternalHooks).run)
		.mock.calls.filter(([hookName]) => hookName === 'workflow.deactivate')
		.map(([, hookArgs]) => (hookArgs as unknown as [WorkflowEntity])[0].id);
}

function errorLogMessages(): string[] {
	return vi.mocked(Container.get(Logger).error).mock.calls.map(([message]) => message);
}

function observeLifecycleHooks(): void {
	vi.spyOn(Container.get(ExternalHooks), 'hasHook').mockReturnValue(true);
}

/** `publisher` publishes `versionId` through the API; the leader has not applied it yet. */
async function requestPublishByPublisher(workflowId: string, versionId: string): Promise<void> {
	await publisherAgent.post(`/workflows/${workflowId}/activate`).send({ versionId }).expect(200);
}

/** A workflow of the source project that `publisher` published through the API, applied by the leader. */
async function publishedByPublisher(nodes: INode[]): Promise<WorkflowEntity> {
	await linkUserToProject(publisher, source, 'project:admin');
	const workflow = await createWorkflowWithHistory({ nodes }, source);
	await requestPublishByPublisher(workflow.id, workflow.versionId);
	await drain();
	return workflow;
}

/** The `afterActivate` and `afterDeactivate` calls of the workflow, once every queued call ran. */
async function lifecycleHookCalls(workflowId: string): Promise<LifecycleHookCall[]> {
	await Container.get(PublicationLifecycleHooks).shutdown();
	return vi.mocked(Container.get(ExternalHooks).run).mock.calls.flatMap(([hook, hookArgs]) => {
		if (hook !== 'workflow.afterActivate' && hook !== 'workflow.afterDeactivate') return [];
		const [workflow, , actor] = hookArgs as unknown as [
			WorkflowEntity,
			unknown,
			{ id: string } | undefined,
		];
		if (workflow.id !== workflowId) return [];
		const versionId =
			hook === 'workflow.afterActivate' ? workflow.activeVersionId : workflow.versionId;
		return [{ hook, versionId, actorId: actor?.id ?? null }];
	});
}

async function makeRetryDue(workflowId: string): Promise<void> {
	await retryStateRepository
		.createQueryBuilder()
		.update()
		.set({ updatedAt: LONG_AGO })
		.where({ workflowId })
		.execute();
}

describe('PUT /workflows/:workflowId/transfer with the publication service', () => {
	test('an allowed move writes one transfer record and the main registers no trigger', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);

		await move(workflow.id).expect(200);

		expect({
			records: await recordsOf(workflow.id),
			events: fixture.events,
			drainRequests: vi.mocked(Container.get(WorkflowPublicationNotifier).requestDrain).mock.calls
				.length,
		}).toEqual({
			records: [PENDING_TRANSFER(workflow.versionId)],
			events: [],
			drainRequests: 1,
		});
	});

	test('an allowed move re-arms the triggers as the new owner', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);

		await move(workflow.id).expect(200);
		await drain();

		expect({
			armed: armed(workflow.id),
			mapping: await mappingOf(workflow.id),
			activeVersionId: await activeVersionIdOf(workflow.id),
		}).toEqual({
			armed: ARMED_AS(target, ['node-a']),
			mapping: MAPPING_IN(target),
			activeVersionId: workflow.versionId,
		});
	});

	test('a refused move on the main unpublishes, and the leader removes the triggers as A', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a'), externalWebhookNode('1')]);
		refusePublishIn(target);
		const emit = vi.spyOn(Container.get(EventService), 'emit');

		const response = await move(workflow.id).expect(200);
		const atResponse = {
			body: response.body.data,
			deactivatedEvents: emit.mock.calls
				.filter(([eventName]) => eventName === 'workflow-deactivated')
				.map(([, payload]) => payload),
			records: await recordsOf(workflow.id),
			webhookRows: await webhookRowCount(workflow.id),
			removed: removedAs(),
			deactivateHook: deactivateHookWorkflowIds(),
			deactivatedBy: await deactivatedHistoryUserIds(workflow.id),
		};
		await drain();

		expect({
			atResponse,
			afterDrain: {
				webhookRows: await webhookRowCount(workflow.id),
				removedAs: removedAs(),
				externalDeletes: fixture.externalDeletes,
				mapping: await mappingOf(workflow.id),
				triggerStatuses: await triggerStatusCount(workflow.id),
			},
		}).toEqual({
			atResponse: {
				body: { unpublishReasons: [expect.objectContaining({ checkId: 'check-1' })] },
				records: [PENDING_PUBLISH(workflow.versionId)],
				webhookRows: 1,
				removed: [],
				deactivatedEvents: [
					expect.objectContaining({ workflowId: workflow.id, publicApi: false, source: 'ui' }),
				],
				deactivateHook: [workflow.id],
				deactivatedBy: [member.id],
			},
			afterDrain: {
				webhookRows: 0,
				removedAs: [source.id],
				externalDeletes: [source.id],
				mapping: NO_MAPPING,
				triggerStatuses: 0,
			},
		});
	});

	test('a publish check of the destination that does not answer fails the move and keeps the owner', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		const policyEnforcementService = Container.get(PolicyEnforcementService);
		vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
		vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockRejectedValue(
			new Error('policy store is down'),
		);

		await move(workflow.id).expect(500);

		expect(await ownerProjectIdOf(workflow.id)).toBe(source.id);
	});

	test('a failure after the enqueue in the move rolls back the owner, the folder, the credential shares, and the outbox record', async () => {
		const destinationFolder = await createFolder(target, { name: 'Destination' });
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		const credential = await saveCredential(randomCredentialPayload(), {
			project: source,
			role: 'credential:owner',
		});
		const enqueue = outboxRepository.enqueueMovedWorkflows.bind(outboxRepository);
		vi.spyOn(outboxRepository, 'enqueueMovedWorkflows').mockImplementation(
			async (workflowIds, unpublishedIds, ctx) => {
				await enqueue(workflowIds, unpublishedIds, ctx);
				throw new Error('write failed');
			},
		);

		await move(workflow.id, {
			destinationParentFolderId: destinationFolder.id,
			shareCredentials: [credential.id],
		}).expect(500);

		const { parentFolder } = await Container.get(WorkflowRepository).findOneOrFail({
			where: { id: workflow.id },
			relations: { parentFolder: true },
		});
		expect({
			owner: await ownerProjectIdOf(workflow.id),
			parentFolderId: parentFolder?.id ?? null,
			sharesInTarget: await Container.get(SharedCredentialsRepository).countBy({
				credentialsId: credential.id,
				projectId: target.id,
			}),
			records: await recordsOf(workflow.id),
		}).toEqual({ owner: source.id, parentFolderId: null, sharesInTarget: 0, records: [] });
	});

	test('a failed owner cache delete after the commit is logged, and the move reports success', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		const cacheService = Container.get(CacheService);
		const deleteFromHash = cacheService.deleteFromHash.bind(cacheService);
		vi.spyOn(cacheService, 'deleteFromHash').mockImplementation(async (key, field) => {
			if (key === OWNER_CACHE) throw new Error('cache unavailable');
			await deleteFromHash(key, field);
		});

		const response = await move(workflow.id);

		expect({
			status: response.status,
			cacheDeleteLogged: errorLogMessages().some((message) => message.includes('owner cache')),
		}).toEqual({ status: 200, cacheDeleteLogged: true });
	});

	test('a trigger credential that the destination cannot use unpublishes the workflow after the commit', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		await addCredentialOnlyHeldBy(workflow.versionId, source);

		const response = await move(workflow.id).expect(200);
		const atResponse = {
			error: response.body.data?.error?.name,
			deactivateHook: deactivateHookWorkflowIds(),
			deactivatedBy: await deactivatedHistoryUserIds(workflow.id),
		};
		await drain();

		expect({ atResponse, mapping: await mappingOf(workflow.id) }).toEqual({
			atResponse: {
				error: 'TriggerCredentialAccessError',
				deactivateHook: [workflow.id],
				deactivatedBy: [member.id],
			},
			mapping: NO_MAPPING,
		});
	});

	test('a failed publisher lookup in the credential check after the commit is logged, and the workflow stays published', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		vi.spyOn(
			Container.get(WorkflowPublisherService),
			'findPublisherUserIdForAccessCheck',
		).mockRejectedValueOnce(new Error('publishers are down'));

		const response = await move(workflow.id).expect(200);

		expect({
			body: response.body,
			activeVersionId: await activeVersionIdOf(workflow.id),
			checkLogged: errorLogMessages().some((message) =>
				message.includes(`Failed to check the credentials of workflow "${workflow.id}"`),
			),
		}).toEqual({ body: {}, activeVersionId: workflow.versionId, checkLogged: true });
	});

	test('the main checks the credentials as the destination and unpublishes when the owner cache still holds the source', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		await addCredentialOnlyHeldBy(workflow.versionId, source);
		const cacheService = Container.get(CacheService);
		await cacheService.setHash(OWNER_CACHE, { [workflow.id]: { ...source } });
		const deleteFromHash = cacheService.deleteFromHash.bind(cacheService);
		vi.spyOn(cacheService, 'deleteFromHash').mockImplementation(async (key, field) => {
			if (key === OWNER_CACHE) throw new Error('cache unavailable');
			await deleteFromHash(key, field);
		});

		const response = await move(workflow.id).expect(200);

		expect(response.body.data?.error?.name).toBe('TriggerCredentialAccessError');
	});

	test('a credential check that fails after another version is published leaves that version published', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		const newVersionId = randomUUID();
		await createWorkflowHistory({ ...workflow, versionId: newVersionId }, source);
		vi.spyOn(
			Container.get(ActiveWorkflowManager),
			'checkTriggerCredentialAccess',
		).mockImplementation(async () => {
			await setActiveVersion(workflow.id, newVersionId);
			throw NO_CREDENTIAL_ACCESS;
		});

		const response = await move(workflow.id).expect(200);

		expect({
			body: response.body,
			activeVersionId: await activeVersionIdOf(workflow.id),
			deactivatedBy: await deactivatedHistoryUserIds(workflow.id),
		}).toEqual({ body: {}, activeVersionId: newVersionId, deactivatedBy: [] });
	});

	test('a credential check that fails after another move takes the workflow back leaves it published', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		vi.spyOn(
			Container.get(ActiveWorkflowManager),
			'checkTriggerCredentialAccess',
		).mockImplementation(async () => {
			await Container.get(SharedWorkflowRepository).update(
				{ workflowId: workflow.id, role: 'workflow:owner' },
				{ projectId: source.id },
			);
			throw NO_CREDENTIAL_ACCESS;
		});

		await move(workflow.id).expect(200);

		expect(await activeVersionIdOf(workflow.id)).toBe(workflow.versionId);
	});

	test('a destination refusal of a version replaced before the move fails the move with a conflict and keeps the owner', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		const newVersionId = randomUUID();
		await createWorkflowHistory({ ...workflow, versionId: newVersionId }, source);
		const policyEnforcementService = Container.get(PolicyEnforcementService);
		vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
		vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockImplementation(async () => {
			await setActiveVersion(workflow.id, newVersionId);
			throw POLICY_REFUSAL;
		});

		const response = await move(workflow.id);

		expect({
			status: response.status,
			owner: await ownerProjectIdOf(workflow.id),
		}).toEqual({ status: 409, owner: source.id });
	});

	test('a destination refusal of a workflow unpublished before the move moves it and reports no unpublish', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		const policyEnforcementService = Container.get(PolicyEnforcementService);
		vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
		vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockImplementation(async () => {
			await Container.get(WorkflowRepository).update(
				{ id: workflow.id },
				{ activeVersionId: null, active: false },
			);
			throw POLICY_REFUSAL;
		});

		const response = await move(workflow.id);

		expect({
			status: response.status,
			body: response.body,
			owner: await ownerProjectIdOf(workflow.id),
		}).toEqual({ status: 200, body: {}, owner: target.id });
	});

	test('a move to B of a workflow that A refused re-arms after a temporary arm failure', async () => {
		const workflow = await createWorkflowWithHistory(
			{ active: true, nodes: [triggerNode('a')] },
			source,
		);
		await setActiveVersion(workflow.id, workflow.versionId);
		refusePublishIn(source);
		await apply(workflow.id, workflow.versionId);
		vi.mocked(Container.get(PolicyEnforcementService).enforceWorkflowPublish).mockResolvedValue(
			mock<PolicyCleared<'workflowPublish'>>(),
		);
		fixture.failuresLeft = TRIGGER_ACTIVATION_MAX_ATTEMPTS;

		await move(workflow.id).expect(200);
		const retryNoteAfterMove = await retryStateRepository.findOneBy({ workflowId: workflow.id });
		await drain();
		const delayAfterFailure = (await retryStateRepository.findOneBy({ workflowId: workflow.id }))
			?.retryDelaySeconds;
		await retryStateRepository
			.createQueryBuilder()
			.update()
			.set({ updatedAt: LONG_AGO })
			.where({ workflowId: workflow.id })
			.execute();
		await Container.get(WorkflowPublicationReconciler).reconcile('reconcile');

		expect({ retryNoteAfterMove, delayAfterFailure, armed: armed(workflow.id) }).toEqual({
			retryNoteAfterMove: expect.objectContaining({
				retryDelaySeconds: FIRST_RETRY_DELAY_SECONDS,
				fromUserRequest: true,
			}),
			delayAfterFailure: FIRST_RETRY_DELAY_SECONDS,
			armed: ARMED_AS(target, ['node-a']),
		});
	});

	test('a retry note that the report of the old owner writes after the move does not block the retry in B', async () => {
		const workflow = await createWorkflowWithHistory(
			{ active: true, nodes: [triggerNode('a')] },
			source,
		);
		await setActiveVersion(workflow.id, workflow.versionId);
		fixture.failuresLeft = TRIGGER_ACTIVATION_MAX_ATTEMPTS;

		await move(workflow.id).expect(200);
		await retryStateRepository.suppressRetry(workflow.id, workflow.versionId);
		await drain();
		const delayAfterFailure = (await retryStateRepository.findOneBy({ workflowId: workflow.id }))
			?.retryDelaySeconds;

		expect(delayAfterFailure).toBe(FIRST_RETRY_DELAY_SECONDS);
	});

	test('a failed unpublish after the credential check is logged, and the response reports no unpublish', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		await addCredentialOnlyHeldBy(workflow.versionId, source);
		vi.spyOn(Container.get(WorkflowPublishHistoryRepository), 'addRecord').mockRejectedValue(
			new Error('history is down'),
		);

		const response = await move(workflow.id).expect(200);

		expect({
			body: response.body,
			activeVersionId: await activeVersionIdOf(workflow.id),
			unpublishLogged: errorLogMessages().some((message) =>
				message.includes(`Failed to unpublish workflow "${workflow.id}"`),
			),
		}).toEqual({ body: {}, activeVersionId: workflow.versionId, unpublishLogged: true });
	});

	test('an allowed move: the leader removes the external webhook as A', async () => {
		const workflow = await armedWorkflowIn(source, [externalWebhookNode('2')]);

		await move(workflow.id).expect(200);
		await drain();

		expect(fixture.externalDeletes).toEqual([source.id]);
	});

	test('an allowed move of a version with duplicate node ids ends with a healed version armed as the new owner', async () => {
		const workflow = await createWorkflowWithHistory(
			{ active: true, nodes: [triggerNode('a'), { ...triggerNode('b'), id: 'node-a' }] },
			source,
		);
		await setActiveVersion(workflow.id, workflow.versionId);
		await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
			workflow.id,
			workflow.versionId,
			source.id,
		);

		await move(workflow.id).expect(200);
		await drain();

		const activeVersionId = await activeVersionIdOf(workflow.id);
		const armedProjects = new Set(Object.values(armed(workflow.id)));
		expect({
			healed: activeVersionId !== workflow.versionId,
			armedCount: Object.keys(armed(workflow.id)).length,
			armedProjects: [...armedProjects],
			mapping: await mappingOf(workflow.id),
		}).toEqual({
			healed: true,
			armedCount: 2,
			armedProjects: [target.id],
			mapping: MAPPING_IN(target),
		});
	});

	test.each(['startup', 'reconcile'] as const)(
		'a move over a pending %s record sets the reason to transfer and keeps its version',
		async (reason) => {
			const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
			await outboxRepository.enqueue(workflow.id, `${reason}-version`, reason);

			await move(workflow.id).expect(200);

			expect(await recordsOf(workflow.id)).toEqual([PENDING_TRANSFER(`${reason}-version`)]);
		},
	);

	test('a move over a pending publish record keeps the reason publish and its version', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		await outboxRepository.enqueue(workflow.id, 'pending-version', 'publish');

		await move(workflow.id).expect(200);

		expect(await recordsOf(workflow.id)).toEqual([PENDING_PUBLISH('pending-version')]);
	});

	test('an allowed move fires afterActivate only for the publish of the user', async () => {
		observeLifecycleHooks();
		const workflow = await publishedByPublisher([triggerNode('a')]);

		await move(workflow.id).expect(200);
		await drain();

		expect(await lifecycleHookCalls(workflow.id)).toEqual([
			AFTER_ACTIVATE(workflow.versionId, publisher),
		]);
	});

	test('a refused move fires afterDeactivate once with the unpublished version and the mover', async () => {
		observeLifecycleHooks();
		const workflow = await publishedByPublisher([triggerNode('a')]);
		refusePublishIn(target);

		await move(workflow.id).expect(200);
		await drain();

		expect(await lifecycleHookCalls(workflow.id)).toEqual([
			AFTER_ACTIVATE(workflow.versionId, publisher),
			AFTER_DEACTIVATE(workflow.versionId, member),
		]);
	});

	test('a move whose arm works on the retry fires afterActivate only for the publish of the user', async () => {
		observeLifecycleHooks();
		const workflow = await publishedByPublisher([triggerNode('a')]);
		fixture.failuresLeft = TRIGGER_ACTIVATION_MAX_ATTEMPTS;

		await move(workflow.id).expect(200);
		await drain();
		await makeRetryDue(workflow.id);
		await Container.get(WorkflowPublicationReconciler).reconcile('reconcile');

		expect({ armed: armed(workflow.id), hooks: await lifecycleHookCalls(workflow.id) }).toEqual({
			armed: ARMED_AS(target, ['node-a']),
			hooks: [AFTER_ACTIVATE(workflow.versionId, publisher)],
		});
	});

	test('a move while a publish of the user is in progress fires afterActivate for each publish of the user', async () => {
		observeLifecycleHooks();
		const workflow = await publishedByPublisher([triggerNode('a')]);
		const { versionId: secondVersionId } = await createWorkflowHistoryItem(workflow.id, {
			nodes: [triggerNode('b')],
		});
		await requestPublishByPublisher(workflow.id, secondVersionId);
		const inProgress = await outboxRepository.claimNextPendingRecord();

		await move(workflow.id).expect(200);
		await consumer.processRecord(inProgress!, abortSignal);
		await drain();

		expect(await lifecycleHookCalls(workflow.id)).toEqual([
			AFTER_ACTIVATE(workflow.versionId, publisher),
			AFTER_ACTIVATE(secondVersionId, publisher),
		]);
	});

	test('a move after a failed publish of the user fires afterActivate once when the destination arms that version', async () => {
		observeLifecycleHooks();
		const workflow = await publishedByPublisher([triggerNode('a')]);
		const { versionId: secondVersionId } = await createWorkflowHistoryItem(workflow.id, {
			nodes: [triggerNode('b')],
		});
		fixture.failuresLeft = TRIGGER_ACTIVATION_MAX_ATTEMPTS;
		await requestPublishByPublisher(workflow.id, secondVersionId);
		await drain();

		await move(workflow.id).expect(200);
		await drain();

		expect(await lifecycleHookCalls(workflow.id)).toEqual([
			AFTER_ACTIVATE(workflow.versionId, publisher),
			AFTER_ACTIVATE(secondVersionId, publisher),
		]);
	});

	test('an owner change without a record after a failed publish of the user fires afterActivate once when the retry arms that version', async () => {
		observeLifecycleHooks();
		const workflow = await publishedByPublisher([triggerNode('a')]);
		const { versionId: secondVersionId } = await createWorkflowHistoryItem(workflow.id, {
			nodes: [triggerNode('b')],
		});
		fixture.failuresLeft = TRIGGER_ACTIVATION_MAX_ATTEMPTS;
		await requestPublishByPublisher(workflow.id, secondVersionId);
		await drain();

		await Container.get(SharedWorkflowRepository).update(
			{ workflowId: workflow.id, role: 'workflow:owner' },
			{ projectId: target.id },
		);
		await makeRetryDue(workflow.id);
		await Container.get(WorkflowPublicationReconciler).reconcile('reconcile');

		expect(await lifecycleHookCalls(workflow.id)).toEqual([
			AFTER_ACTIVATE(workflow.versionId, publisher),
			AFTER_ACTIVATE(secondVersionId, publisher),
		]);
	});

	test('a move to another folder in the same project keeps the owner sharing row', async () => {
		const folder = await createFolder(source, { name: 'Folder' });
		const workflow = await createWorkflowWithHistory({ nodes: [triggerNode('a')] }, source);
		const sharedWorkflowRepository = Container.get(SharedWorkflowRepository);
		await sharedWorkflowRepository.update(
			{ workflowId: workflow.id, role: 'workflow:owner' },
			{ createdAt: LONG_AGO },
		);

		await move(workflow.id, {
			destinationProjectId: source.id,
			destinationParentFolderId: folder.id,
		}).expect(200);

		const owner = await sharedWorkflowRepository.findOneByOrFail({
			workflowId: workflow.id,
			role: 'workflow:owner',
		});
		expect(owner.createdAt).toEqual(LONG_AGO);
	});

	test('a move to another folder in the same project removes an extra owner sharing row', async () => {
		const folder = await createFolder(source, { name: 'Folder' });
		const workflow = await createWorkflowWithHistory({ nodes: [triggerNode('a')] }, source);
		const sharedWorkflowRepository = Container.get(SharedWorkflowRepository);
		await sharedWorkflowRepository.insert({
			workflowId: workflow.id,
			projectId: target.id,
			role: 'workflow:owner',
		});

		await move(workflow.id, {
			destinationProjectId: source.id,
			destinationParentFolderId: folder.id,
		}).expect(200);

		const sharings = await sharedWorkflowRepository.findBy({ workflowId: workflow.id });
		expect(sharings.map(({ projectId, role }) => ({ projectId, role }))).toEqual([
			{ projectId: source.id, role: 'workflow:owner' },
		]);
	});

	test('a move to another folder in the same project writes no outbox record', async () => {
		const folder = await createFolder(source, { name: 'Folder' });
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);

		await move(workflow.id, {
			destinationProjectId: source.id,
			destinationParentFolderId: folder.id,
		}).expect(200);

		expect(await recordsOf(workflow.id)).toEqual([]);
	});
});

describe('POST /workflows/:workflowId/activate with the publication service', () => {
	function publish(workflowId: string, versionId: string) {
		return authMemberAgent.post(`/workflows/${workflowId}/activate`).send({ versionId });
	}

	async function activatedHistoryCount(workflowId: string): Promise<number> {
		return await Container.get(WorkflowPublishHistoryRepository).countBy({
			workflowId,
			event: 'activated',
		});
	}

	test('a publish with a registered check that allows it writes the active version and one publish record', async () => {
		const workflow = await createWorkflowWithHistory({ nodes: [triggerNode('a')] }, source);
		refusePublishIn(target);

		const response = await publish(workflow.id, workflow.versionId);

		expect({
			status: response.status,
			activeVersionId: await activeVersionIdOf(workflow.id),
			records: await recordsOf(workflow.id),
		}).toEqual({
			status: 200,
			activeVersionId: workflow.versionId,
			records: [PENDING_PUBLISH(workflow.versionId)],
		});
	});

	test('a republish of the published version with a registered check keeps the version and writes a publish record', async () => {
		const workflow = await armedWorkflowIn(source, [triggerNode('a')]);
		refusePublishIn(target);

		const response = await publish(workflow.id, workflow.versionId);

		expect({
			status: response.status,
			records: await recordsOf(workflow.id),
		}).toEqual({
			status: 200,
			records: [PENDING_PUBLISH(workflow.versionId)],
		});
	});

	test('a publish that loses a race with a move to another project fails with a conflict and writes nothing', async () => {
		const workflow = await createWorkflowWithHistory({ nodes: [triggerNode('a')] }, source);
		const policyEnforcementService = Container.get(PolicyEnforcementService);
		vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
		vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockImplementation(
			async ({ projectId }) => {
				if (projectId === source.id) await move(workflow.id).expect(200);
				return {} as never;
			},
		);

		const response = await publish(workflow.id, workflow.versionId);

		expect({
			status: response.status,
			activeVersionId: await activeVersionIdOf(workflow.id),
			records: await recordsOf(workflow.id),
			activatedHistory: await activatedHistoryCount(workflow.id),
		}).toEqual({
			status: 409,
			activeVersionId: null,
			records: [],
			activatedHistory: 0,
		});
	});

	test('a publish that checked a stale cached owner fails with a conflict, and the retry checks the real owner and publishes', async () => {
		const workflow = await createWorkflowWithHistory({ nodes: [triggerNode('a')] }, source);
		await Container.get(OwnershipService).setWorkflowProjectCacheEntry(workflow.id, target);
		const policyEnforcementService = Container.get(PolicyEnforcementService);
		vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
		vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockResolvedValue({} as never);

		const first = await publish(workflow.id, workflow.versionId);
		const retry = await publish(workflow.id, workflow.versionId);

		expect([first.status, retry.status]).toEqual([409, 200]);
	});
});

describe('PUT /projects/:projectId/folders/:folderId/transfer with the publication service', () => {
	test('a folder move queues a record only for its published workflows', async () => {
		const folder = await createFolder(source, { name: 'Folder' });
		const published = await armedWorkflowIn(source, [triggerNode('a')], { parentFolder: folder });
		const unpublished = await createWorkflowWithHistory(
			{ nodes: [triggerNode('b')], parentFolder: folder },
			source,
		);

		await authMemberAgent
			.put(`/projects/${source.id}/folders/${folder.id}/transfer`)
			.send({ destinationProjectId: target.id, destinationParentFolderId: '0' })
			.expect(200);

		expect({
			published: await recordsOf(published.id),
			unpublished: await recordsOf(unpublished.id),
		}).toEqual({ published: [PENDING_TRANSFER(published.versionId)], unpublished: [] });
	});

	test('a folder move with a refused workflow whose version is replaced before the move fails with a conflict and moves no workflow', async () => {
		const folder = await createFolder(source, { name: 'Folder' });
		const refused = await armedWorkflowIn(source, [triggerNode('a')], { parentFolder: folder });
		const allowed = await armedWorkflowIn(source, [triggerNode('b')], { parentFolder: folder });
		const newVersionId = randomUUID();
		await createWorkflowHistory({ ...refused, versionId: newVersionId }, source);
		const policyEnforcementService = Container.get(PolicyEnforcementService);
		vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
		vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockImplementation(
			async ({ workflow }) => {
				if (workflow.id === refused.id) {
					await setActiveVersion(refused.id, newVersionId);
					throw POLICY_REFUSAL;
				}
				return mock<PolicyCleared<'workflowPublish'>>();
			},
		);

		const response = await authMemberAgent
			.put(`/projects/${source.id}/folders/${folder.id}/transfer`)
			.send({ destinationProjectId: target.id, destinationParentFolderId: '0' });

		expect({
			status: response.status,
			allowedOwner: await ownerProjectIdOf(allowed.id),
		}).toEqual({ status: 409, allowedOwner: source.id });
	});

	test.runIf(process.env.DB_TYPE === 'postgresdb')(
		'a folder move that unpublishes a refused workflow takes no outbox record before a lower id',
		async () => {
			const folder = await createFolder(source, { name: 'Folder' });
			await armedWorkflowIn(source, [triggerNode('a')], { id: 'wf-a', parentFolder: folder });
			await armedWorkflowIn(source, [triggerNode('z')], { id: 'wf-z', parentFolder: folder });
			const policyEnforcementService = Container.get(PolicyEnforcementService);
			vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
			vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockImplementation(
				async ({ workflow }) => {
					if (workflow.id === 'wf-z') throw POLICY_REFUSAL;
					return mock<PolicyCleared<'workflowPublish'>>();
				},
			);
			const blockerDataSource = new DataSource(Container.get(DbConnectionOptions).getOptions());
			const probeDataSource = new DataSource(Container.get(DbConnectionOptions).getOptions());
			await blockerDataSource.initialize();
			await probeDataSource.initialize();
			const outboxTable = probeDataSource
				.getMetadata('WorkflowPublicationOutbox')
				.tablePath.split('.')
				.map((part) => `"${part}"`)
				.join('.');
			const insertPending = `INSERT INTO ${outboxTable} ("workflowId", "publishedVersionId", "status", "reason") VALUES ($1, 'v', 'pending', 'publish')`;
			const blocker = blockerDataSource.createQueryRunner();
			const probe = probeDataSource.createQueryRunner();

			await blocker.startTransaction();
			await blocker.query(insertPending, ['wf-a']);
			const moveStatus = authMemberAgent
				.put(`/projects/${source.id}/folders/${folder.id}/transfer`)
				.send({ destinationProjectId: target.id, destinationParentFolderId: '0' })
				.then((response) => response.status);
			let waitingLocks = 0;
			for (let attempt = 0; waitingLocks === 0 && attempt < 100; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				const [row]: Array<{ count: number }> = await probe.query(
					'SELECT count(*)::int AS count FROM pg_locks WHERE NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())',
				);
				waitingLocks = row.count;
			}
			await probe.startTransaction();
			await probe.query("SET LOCAL lock_timeout = '500ms'");
			const refusedRecordTaken = await probe.query(insertPending, ['wf-z']).then(
				() => false,
				() => true,
			);
			await probe.rollbackTransaction();
			await blocker.rollbackTransaction();
			const status = await moveStatus;
			await probe.release();
			await blocker.release();
			await blockerDataSource.destroy();
			await probeDataSource.destroy();

			expect({ refusedRecordTaken, status }).toEqual({ refusedRecordTaken: false, status: 200 });
		},
	);
});
