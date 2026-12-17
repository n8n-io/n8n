import type { SourceControlledFile } from '@n8n/api-types';
import { CacheService, WorkflowPublishedDataService } from '@n8n/backend-services';
import {
	createTeamProject,
	createWorkflowWithHistory,
	getPersonalProject,
	mockInstance,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import { WorkflowsConfig } from '@n8n/config';
import { NODE_ID_MAX_LENGTH } from '@n8n/constants';
import type { Project, WorkflowEntity, WorkflowPublicationReason } from '@n8n/db';
import {
	ProjectRepository,
	ScheduledJobRepository,
	SharedWorkflowRepository,
	WorkflowPublicationOutboxRepository,
	WorkflowPublicationRetryStateRepository,
	WorkflowPublicationTriggerStatusRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
} from '@n8n/db';
import type { PolicyCleared } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UserError } from '@n8n/errors';
import { ActiveWorkflowTriggers, ExternalSecretsProxy, InstanceSettings } from 'n8n-core';
import type {
	INode,
	INodeType,
	INodeTypeData,
	ITriggerFunctions,
	ITriggerResponse,
	WorkflowActivateMode,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { v4 as uuid } from 'uuid';
import type { MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ActiveExecutions } from '@/active-executions';
import { ActiveWorkflowManager } from '@/active-workflow-manager';
import { TRIGGER_ACTIVATION_MAX_ATTEMPTS } from '@/constants';
import { ExecutionService } from '@/executions/execution.service';
import { CredentialsPermissionChecker } from '@/executions/pre-execution-checks';
import { ExternalHooks } from '@/external-hooks';
import { PolicyEnforcementService } from '@/policy/policy-enforcement.service';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { Reset } from '@/commands/user-management/reset';
import { SourceControlImportService } from '@/modules/source-control.ee/source-control-import.service.ee';
import { Push } from '@/push';
import { OwnershipTransferService } from '@/services/ownership-transfer/ownership-transfer.service';
import { ProjectService } from '@/services/project.service.ee';
import { Telemetry } from '@/telemetry';
import * as WorkflowExecuteAdditionalData from '@/workflow-execute-additional-data';
import { WorkflowPublicationOutboxConsumer } from '@/workflows/publication/workflow-publication-outbox-consumer';
import { WorkflowPublicationReconciler } from '@/workflows/publication/workflow-publication-reconciler.service';
import { WorkflowPublisherService } from '@/workflows/workflow-publisher.service';
import { WorkflowService } from '@/workflows/workflow.service';

import { createDueJobFactory, workflowOwned } from '../scheduling/shared/job-factory';
import { createMember, createOwner } from '../shared/db/users';
import { createWorkflowHistoryItem } from '../shared/db/workflow-history';
import * as utils from '../shared/utils/';

vi.mock('@/constants', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/constants')>()),
	WORKFLOW_REACTIVATE_INITIAL_TIMEOUT: 1,
}));

mockInstance(ActiveExecutions);
mockInstance(Push);
mockInstance(ExternalSecretsProxy);
mockInstance(ExecutionService);
mockInstance(ExternalHooks);
mockInstance(Telemetry);

const RECORDING_TRIGGER_TYPE = 'n8n-nodes-base.recordingTrigger';
const OWNER_CACHE = 'workflow-project';
const FIRST_RETRY_DELAY_SECONDS = 60;
const LONG_AGO = new Date('2000-01-01T00:00:00.000Z');

const UNREACHABLE = Object.assign(new Error('connect EHOSTUNREACH 10.0.0.1:993'), {
	code: 'EHOSTUNREACH',
});

type TriggerEvent = {
	event: 'armed' | 'removed';
	nodeId: string;
	projectId: string | undefined;
	mode?: WorkflowActivateMode;
};

const fixture: {
	getBase: MockInstance<typeof WorkflowExecuteAdditionalData.getBase> | undefined;
	events: TriggerEvent[];
	failure: Error | undefined;
	failuresLeft: number;
	closeFailure: Error | undefined;
} = {
	getBase: undefined,
	events: [],
	failure: undefined,
	failuresLeft: 0,
	closeFailure: undefined,
};

/** The project of the latest `getBase` call, which the activator made for this start or stop. */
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
		if (fixture.failure) throw fixture.failure;
		fixture.events.push({
			event: 'armed',
			nodeId: id,
			projectId: latestGetBaseProject(),
			mode: this.getActivationMode(),
		});
		return {
			closeFunction: async () => {
				if (fixture.closeFailure) throw fixture.closeFailure;
				fixture.events.push({ event: 'removed', nodeId: id, projectId: latestGetBaseProject() });
			},
		};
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

/** Each registered trigger, with the project it was armed as. */
const ARMED_AS = (project: Project, nodeIds: string[]): Record<string, string> =>
	Object.fromEntries(nodeIds.map((nodeId) => [nodeId, project.id]));

const NOTHING_ARMED: Record<string, string> = {};

const MAPPING_IN = (project: Project) => ({ present: true, publishedProjectId: project.id });

const NO_MAPPING = { present: false, publishedProjectId: null };

const POLICY_REFUSAL = new PolicyViolationError([
	{ kind: 'node-type-unavailable', checkId: 'check-1', message: 'Refused in the new project' },
]);

const abortSignal = new AbortController().signal;

let consumer: WorkflowPublicationOutboxConsumer;
let reconciler: WorkflowPublicationReconciler;
let outboxRepository: WorkflowPublicationOutboxRepository;
let publishedVersionRepository: WorkflowPublishedVersionRepository;
let retryStateRepository: WorkflowPublicationRetryStateRepository;
let cacheService: CacheService;
let activeWorkflowTriggers: ActiveWorkflowTriggers;
let originalUseWorkflowPublicationService: boolean;

beforeAll(async () => {
	await testDb.init();

	const nodes: INodeTypeData = {
		[RECORDING_TRIGGER_TYPE]: { type: recordingTrigger, sourcePath: '' },
	};
	await utils.initNodeTypes(nodes);

	Container.get(InstanceSettings).markAsLeader();
	const workflowsConfig = Container.get(WorkflowsConfig);
	originalUseWorkflowPublicationService = workflowsConfig.useWorkflowPublicationService;
	workflowsConfig.useWorkflowPublicationService = true;

	consumer = Container.get(WorkflowPublicationOutboxConsumer);
	reconciler = Container.get(WorkflowPublicationReconciler);
	outboxRepository = Container.get(WorkflowPublicationOutboxRepository);
	publishedVersionRepository = Container.get(WorkflowPublishedVersionRepository);
	retryStateRepository = Container.get(WorkflowPublicationRetryStateRepository);
	cacheService = Container.get(CacheService);
	activeWorkflowTriggers = Container.get(ActiveWorkflowTriggers);
});

beforeEach(() => {
	fixture.getBase = vi.spyOn(WorkflowExecuteAdditionalData, 'getBase');
});

afterEach(async () => {
	vi.restoreAllMocks();
	fixture.events = [];
	fixture.failure = undefined;
	fixture.failuresLeft = 0;
	fixture.closeFailure = undefined;
	await Container.get(ActiveWorkflowManager).removeAll();
	await cacheService.delete(OWNER_CACHE);
	await testDb.truncate([
		'ScheduledJob',
		'WorkflowPublishedVersion',
		'WorkflowPublicationRetryState',
		'WorkflowPublicationOutbox',
		'WorkflowPublicationTriggerStatus',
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

async function apply(
	workflowId: string,
	versionId: string,
	reason: WorkflowPublicationReason = 'publish',
): Promise<number> {
	await outboxRepository.enqueue(workflowId, versionId, reason);
	const record = await outboxRepository.claimNextPendingRecord();
	await consumer.processRecord(record!, abortSignal);
	return record!.id;
}

/** A workflow of `project`, published and armed there by the leader. */
async function armedWorkflowIn(project: Project, nodes: INode[]): Promise<WorkflowEntity> {
	const workflow = await createWorkflowWithHistory({ active: true, nodes }, project);
	await setActiveVersion(workflow.id, workflow.versionId);
	await apply(workflow.id, workflow.versionId);
	return workflow;
}

async function changeOwner(workflow: WorkflowEntity, to: Project): Promise<void> {
	await Container.get(SharedWorkflowRepository).update(
		{ workflowId: workflow.id, role: 'workflow:owner' },
		{ projectId: to.id },
	);
}

async function addVersion(workflow: WorkflowEntity, nodes: INode[]): Promise<string> {
	const versionId = uuid();
	await createWorkflowHistoryItem(workflow.id, { versionId, nodes, connections: {} });
	await setActiveVersion(workflow.id, versionId);
	return versionId;
}

function refuseInProject(project: Project): void {
	const policyEnforcementService = Container.get(PolicyEnforcementService);
	vi.spyOn(policyEnforcementService, 'hasChecksFor').mockReturnValue(true);
	vi.spyOn(policyEnforcementService, 'enforceWorkflowPublish').mockImplementation(
		async ({ projectId }) => {
			if (projectId === project.id) throw POLICY_REFUSAL;
			return mock<PolicyCleared<'workflowPublish'>>();
		},
	);
}

async function makeRetryDue(workflowId: string): Promise<void> {
	await retryStateRepository
		.createQueryBuilder()
		.update()
		.set({ updatedAt: LONG_AGO })
		.where({ workflowId })
		.execute();
}

async function retryDelay(workflowId: string): Promise<number | null | undefined> {
	return (await retryStateRepository.findOneBy({ workflowId }))?.retryDelaySeconds;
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

function removedAs(): (string | undefined)[] {
	return fixture.events
		.filter(({ event }) => event === 'removed')
		.map(({ projectId }) => projectId);
}

function armModes(): (WorkflowActivateMode | undefined)[] {
	return fixture.events.filter(({ event }) => event === 'armed').map(({ mode }) => mode);
}

async function mappingOf(workflowId: string) {
	const mapping = await publishedVersionRepository.findOneBy({ workflowId });
	return { present: mapping !== null, publishedProjectId: mapping?.publishedProjectId ?? null };
}

async function statusOf(recordId: number): Promise<string> {
	return (await outboxRepository.findOneByOrFail({ id: recordId })).status;
}

async function triggerStatuses(workflowId: string): Promise<string[]> {
	const rows = await Container.get(WorkflowPublicationTriggerStatusRepository).findBy({
		workflowId,
	});
	return [...new Set(rows.map(({ status }) => status))];
}

/** A workflow armed as `from`, whose owner row now names `to`. */
async function movedWorkflow(from: Project, to: Project, nodes: INode[]): Promise<WorkflowEntity> {
	const workflow = await armedWorkflowIn(from, nodes);
	await changeOwner(workflow, to);
	fixture.events = [];
	return workflow;
}

/** The cache answers each owner delete with an error. */
function failOwnerCacheDeletes(): void {
	const deleteFromHash = cacheService.deleteFromHash.bind(cacheService);
	vi.spyOn(cacheService, 'deleteFromHash').mockImplementation(async (key, field) => {
		if (key === OWNER_CACHE) throw new Error('cache unavailable');
		await deleteFromHash(key, field);
	});
}

/** The record is aborted at its first step, the owner cache delete. */
function abortAtOwnerCacheDelete(controller: AbortController): void {
	const deleteFromHash = cacheService.deleteFromHash.bind(cacheService);
	vi.spyOn(cacheService, 'deleteFromHash').mockImplementationOnce(async (key, field) => {
		controller.abort();
		await deleteFromHash(key, field);
	});
}

async function processNext(signal = abortSignal): Promise<number> {
	const record = await outboxRepository.claimNextPendingRecord();
	await consumer.processRecord(record!, signal);
	return record!.id;
}

async function retryDue(workflowId: string): Promise<void> {
	await makeRetryDue(workflowId);
	await reconciler.reconcile('reconcile');
}

describe('owner mismatch on the leader (integration)', () => {
	test('a first publish that fails on a temporary error grows its retry delay', async () => {
		const project = await createTeamProject();
		const workflow = await createWorkflowWithHistory(
			{ active: true, nodes: [triggerNode('a')] },
			project,
		);
		await setActiveVersion(workflow.id, workflow.versionId);
		vi.spyOn(
			Container.get(WorkflowPublisherService),
			'findPublisherUserIdForAccessCheck',
		).mockRejectedValue(new Error('connection lost'));

		await apply(workflow.id, workflow.versionId);
		const firstDelay = await retryDelay(workflow.id);
		await retryDue(workflow.id);
		const secondDelay = await retryDelay(workflow.id);

		expect([firstDelay, secondDelay]).toEqual([
			FIRST_RETRY_DELAY_SECONDS,
			2 * FIRST_RETRY_DELAY_SECONDS,
		]);
	});

	test('a refused publish of a new version keeps the old triggers and the mapping', async () => {
		const project = await createTeamProject();
		const workflow = await armedWorkflowIn(project, [triggerNode('a')]);
		const versionId = await addVersion(workflow, [triggerNode('b')]);
		refuseInProject(project);

		await apply(workflow.id, versionId);

		expect({ armed: armed(workflow.id), mapping: await mappingOf(workflow.id) }).toEqual({
			armed: ARMED_AS(project, ['node-a']),
			mapping: MAPPING_IN(project),
		});
	});

	test('the owner differs from the column: the leader removes every trigger as the old owner and arms every trigger as the new owner', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a'), triggerNode('b')]);

		await apply(workflow.id, workflow.versionId);

		expect({
			removedAs: removedAs(),
			armed: armed(workflow.id),
			modes: armModes(),
			mapping: await mappingOf(workflow.id),
		}).toEqual({
			removedAs: [oldOwner.id, oldOwner.id],
			armed: ARMED_AS(newOwner, ['node-a', 'node-b']),
			modes: ['update', 'update'],
			mapping: MAPPING_IN(newOwner),
		});
	});

	test('a record that fails before the removal leaves the column different, and the next record repairs it', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		const controller = new AbortController();
		abortAtOwnerCacheDelete(controller);

		await outboxRepository.enqueue(workflow.id, workflow.versionId, 'publish');
		await processNext(controller.signal);
		const mappingAfterFailure = await mappingOf(workflow.id);
		await apply(workflow.id, workflow.versionId);

		expect({ mappingAfterFailure, armed: armed(workflow.id) }).toEqual({
			mappingAfterFailure: MAPPING_IN(oldOwner),
			armed: ARMED_AS(newOwner, ['node-a']),
		});
	});

	test('a retry note without a delay from the old owner does not block the retry after a move', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		await retryStateRepository.suppressRetry(workflow.id, workflow.versionId);
		fixture.failuresLeft = TRIGGER_ACTIVATION_MAX_ATTEMPTS;

		await apply(workflow.id, workflow.versionId, 'reconcile');

		expect(await retryDelay(workflow.id)).toBe(FIRST_RETRY_DELAY_SECONDS);
	});

	test('a failed carry-over of the retry note leaves the column of the old owner', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		vi.spyOn(retryStateRepository, 'carryOverToNewOwner').mockRejectedValueOnce(
			new Error('connection lost'),
		);

		const recordId = await apply(workflow.id, workflow.versionId);

		expect({ mapping: await mappingOf(workflow.id), status: await statusOf(recordId) }).toEqual({
			mapping: MAPPING_IN(oldOwner),
			status: 'failed',
		});
	});

	describe('a permanent failure in the record of the removal', () => {
		const REMOVED_FOR_GOOD = {
			armed: NOTHING_ARMED,
			mapping: NO_MAPPING,
			jobs: 0,
			cached: undefined,
			statuses: ['failed'],
			activeVersionUnchanged: true,
			retryDelay: null,
		};

		const permanentFailures: [
			string,
			(workflow: WorkflowEntity, newOwner: Project) => Promise<string>,
		][] = [
			[
				'a policy refusal',
				async (workflow, newOwner) => {
					refuseInProject(newOwner);
					return workflow.versionId;
				},
			],
			[
				'a credential refusal',
				async (workflow) => {
					vi.spyOn(Container.get(CredentialsPermissionChecker), 'check').mockRejectedValue(
						new UserError('The new project cannot use the credential'),
					);
					return workflow.versionId;
				},
			],
			['a missing version', async () => uuid()],
			[
				'a node id that is too long',
				async (workflow) =>
					await addVersion(workflow, [
						triggerNode('a'),
						{ ...triggerNode('long'), id: 'x'.repeat(NODE_ID_MAX_LENGTH + 1) },
					]),
			],
		];

		async function workflowMovedWithAppliedState(oldOwner: Project, newOwner: Project) {
			const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
			await Container.get(WorkflowPublishedDataService).refreshCache(workflow.id);
			const jobRepository = Container.get(ScheduledJobRepository);
			const createJob = createDueJobFactory(jobRepository, 'mismatch', 'mismatch');
			await createJob(workflowOwned(workflow.id, 'node-not-in-the-version'));
			return workflow;
		}

		test.each(permanentFailures)('%s deletes the mapping row', async (_, causeFailure) => {
			const oldOwner = await createTeamProject();
			const newOwner = await createTeamProject();
			const workflow = await workflowMovedWithAppliedState(oldOwner, newOwner);
			const versionId = await causeFailure(workflow, newOwner);
			const workflowRepository = Container.get(WorkflowRepository);
			const before = await workflowRepository.findOneByOrFail({ id: workflow.id });

			await apply(workflow.id, versionId);

			const after = await workflowRepository.findOneByOrFail({ id: workflow.id });
			expect({
				armed: armed(workflow.id),
				mapping: await mappingOf(workflow.id),
				jobs: await Container.get(ScheduledJobRepository).countBy({
					ownerType: 'workflow',
					ownerId: workflow.id,
				}),
				cached: await cacheService.get(`workflow-published-data:${workflow.id}`),
				statuses: await triggerStatuses(workflow.id),
				activeVersionUnchanged: after.activeVersionId === before.activeVersionId,
				retryDelay: await retryDelay(workflow.id),
			}).toEqual(REMOVED_FOR_GOOD);
		});

		test('after a policy refusal the reconciler queues nothing', async () => {
			const oldOwner = await createTeamProject();
			const newOwner = await createTeamProject();
			const workflow = await workflowMovedWithAppliedState(oldOwner, newOwner);
			refuseInProject(newOwner);
			await apply(workflow.id, workflow.versionId);
			const recordsBefore = await outboxRepository.countBy({ workflowId: workflow.id });

			await reconciler.reconcile('reconcile');

			expect(await outboxRepository.countBy({ workflowId: workflow.id })).toBe(recordsBefore);
		});

		test('a failed removal of the applied state after a missing version still marks the triggers failed', async () => {
			const oldOwner = await createTeamProject();
			const newOwner = await createTeamProject();
			const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
			vi.spyOn(publishedVersionRepository, 'removePublishedVersion').mockRejectedValueOnce(
				new Error('connection lost'),
			);

			await apply(workflow.id, uuid());

			expect(await triggerStatuses(workflow.id)).toEqual(['failed']);
		});
	});

	describe('a failure after the mapping advance keeps the mapping', () => {
		const ADVANCED_NOTHING_ARMED = (newOwner: Project) => ({
			armed: NOTHING_ARMED,
			mapping: MAPPING_IN(newOwner),
			statuses: ['failed'],
		});

		const failuresAfterAdvance: [string, (workflow: WorkflowEntity) => Promise<string>][] = [
			[
				'an arm where every trigger fails with a user error',
				async (workflow) => {
					fixture.failure = new UserError('The polling interval is too short.');
					return workflow.versionId;
				},
			],
			[
				'a version that cannot run on this instance',
				async (workflow) =>
					await addVersion(workflow, [
						triggerNode('a'),
						{ ...triggerNode('unknown'), type: 'n8n-nodes-base.notInstalled' },
					]),
			],
		];

		test.each(failuresAfterAdvance)('%s', async (_, causeFailure) => {
			const oldOwner = await createTeamProject();
			const newOwner = await createTeamProject();
			const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
			const versionId = await causeFailure(workflow);

			await apply(workflow.id, versionId);

			expect({
				armed: armed(workflow.id),
				mapping: await mappingOf(workflow.id),
				statuses: await triggerStatuses(workflow.id),
			}).toEqual(ADVANCED_NOTHING_ARMED(newOwner));
		});
	});

	test('an empty publishedProjectId is a mismatch: the old triggers are removed as the owner', async () => {
		const project = await createTeamProject();
		const workflow = await armedWorkflowIn(project, [triggerNode('a')]);
		await publishedVersionRepository.update(
			{ workflowId: workflow.id },
			{ publishedProjectId: null },
		);
		fixture.events = [];

		await apply(workflow.id, workflow.versionId);

		expect(removedAs()).toEqual([project.id]);
	});

	test('a temporary failure after the removal keeps the mapping, and the retry arms the missing triggers', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		fixture.failuresLeft = TRIGGER_ACTIVATION_MAX_ATTEMPTS;

		await apply(workflow.id, workflow.versionId);
		const mappingAfterFailure = await mappingOf(workflow.id);
		await retryDue(workflow.id);

		expect({ mappingAfterFailure, armed: armed(workflow.id) }).toEqual({
			mappingAfterFailure: MAPPING_IN(newOwner),
			armed: ARMED_AS(newOwner, ['node-a']),
		});
	});

	test('a mismatch record arms as the new owner when the owner cache delete fails', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		failOwnerCacheDeletes();

		const recordId = await apply(workflow.id, workflow.versionId);

		expect({
			armed: armed(workflow.id),
			mapping: await mappingOf(workflow.id),
			status: await statusOf(recordId),
		}).toEqual({
			armed: ARMED_AS(newOwner, ['node-a']),
			mapping: MAPPING_IN(newOwner),
			status: 'completed',
		});
	});

	test('a heal in the record of a move leaves the move to the healed version, so its refusal removes the mapping', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		const brokenVersionId = await addVersion(workflow, [
			triggerNode('a'),
			{ ...triggerNode('b'), id: 'node-a' },
		]);
		vi.spyOn(Container.get(WorkflowService), 'publishAsSystem').mockResolvedValue({
			published: true,
			versionId: 'healed-version',
		});
		refuseInProject(newOwner);

		await apply(workflow.id, brokenVersionId);
		const healedVersionId = await addVersion(workflow, [triggerNode('a'), triggerNode('b')]);
		await apply(workflow.id, healedVersionId);

		expect(await mappingOf(workflow.id)).toEqual(NO_MAPPING);
	});
});

describe('owner changes that queue no record, found by the reconciler (integration)', () => {
	async function recordsOf(workflowId: string): Promise<number> {
		return await outboxRepository.countBy({ workflowId });
	}

	async function teamProjectWithId(id: string): Promise<Project> {
		const projectRepository = Container.get(ProjectRepository);
		return await projectRepository.save(projectRepository.create({ id, name: id, type: 'team' }));
	}

	async function addOwnerRow(workflow: WorkflowEntity, project: Project): Promise<void> {
		await Container.get(SharedWorkflowRepository).insert({
			workflowId: workflow.id,
			projectId: project.id,
			role: 'workflow:owner',
		});
	}

	async function ownerProjectOf(workflowId: string): Promise<Project> {
		const ownerRow = await Container.get(SharedWorkflowRepository).findOneOrFail({
			where: { workflowId, role: 'workflow:owner' },
			relations: { project: true },
		});
		return ownerRow.project;
	}

	describe('a project delete with a target, while two owner rows exist', () => {
		test('nothing happens while two owner rows exist', async () => {
			const oldOwner = await teamProjectWithId(`b${uuid().slice(0, 30)}`);
			const target = await teamProjectWithId(`a${uuid().slice(0, 30)}`);
			const workflow = await armedWorkflowIn(oldOwner, [triggerNode('a')]);
			await addOwnerRow(workflow, target);
			const recordsBefore = await recordsOf(workflow.id);

			await reconciler.reconcile('reconcile');

			expect(await recordsOf(workflow.id)).toBe(recordsBefore);
		});
	});

	test('project delete with a target', async () => {
		const user = await createOwner();
		const deleted = await createTeamProject();
		const target = await createTeamProject();
		const workflow = await armedWorkflowIn(deleted, [triggerNode('a')]);
		fixture.events = [];

		await Container.get(ProjectService).deleteProject(user, deleted.id, {
			migrateToProject: target.id,
		});
		await reconciler.reconcile('reconcile');

		expect({
			removedAs: removedAs(),
			armed: armed(workflow.id),
			mapping: await mappingOf(workflow.id),
		}).toEqual({
			removedAs: [deleted.id],
			armed: ARMED_AS(target, ['node-a']),
			mapping: MAPPING_IN(target),
		});
	});

	test('user delete with a transfer', async () => {
		const member = await createMember();
		const personalProject = await getPersonalProject(member);
		const target = await createTeamProject();
		const workflow = await armedWorkflowIn(personalProject, [triggerNode('a')]);

		await Container.get(OwnershipTransferService).transferAllResources(
			[personalProject.id],
			target.id,
		);
		await reconciler.reconcile('reconcile');

		expect({ armed: armed(workflow.id), mapping: await mappingOf(workflow.id) }).toEqual({
			armed: ARMED_AS(target, ['node-a']),
			mapping: MAPPING_IN(target),
		});
	});

	test('source control pull that changes the owner', async () => {
		const importer = await createOwner();
		const oldOwner = await createTeamProject();
		const target = await createTeamProject();
		const workflow = await armedWorkflowIn(oldOwner, [triggerNode('a')]);
		const workFolder = await mkdtemp(join(tmpdir(), 'owner-mismatch-pull-'));
		const file = join(workFolder, `${workflow.id}.json`);
		await writeFile(
			file,
			JSON.stringify({
				id: workflow.id,
				name: workflow.name,
				versionId: workflow.versionId,
				nodes: workflow.nodes,
				connections: {},
				settings: {},
				parentFolderId: null,
				active: true,
				isArchived: false,
				activeVersionId: workflow.versionId,
				owner: { type: 'team', teamId: target.id, teamName: target.name },
			}),
		);

		try {
			await Container.get(SourceControlImportService).importWorkflowFromWorkFolder(
				[{ id: workflow.id, file } as SourceControlledFile],
				importer.id,
			);
		} finally {
			await rm(workFolder, { recursive: true });
		}
		await reconciler.reconcile('reconcile');

		expect({ armed: armed(workflow.id), mapping: await mappingOf(workflow.id) }).toEqual({
			armed: ARMED_AS(target, ['node-a']),
			mapping: MAPPING_IN(target),
		});
	});

	test('user-management:reset', async () => {
		const oldOwner = await createTeamProject();
		const workflow = await armedWorkflowIn(oldOwner, [triggerNode('a')]);

		await new Reset().run();
		const instanceOwnerProject = await ownerProjectOf(workflow.id);
		await reconciler.reconcile('startup');

		expect({ armed: armed(workflow.id), mapping: await mappingOf(workflow.id) }).toEqual({
			armed: ARMED_AS(instanceOwnerProject, ['node-a']),
			mapping: MAPPING_IN(instanceOwnerProject),
		});
	});

	test('a failed removal of the old triggers waits for its retry delay', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		fixture.closeFailure = UNREACHABLE;
		await reconciler.reconcile('reconcile');
		const recordsAfterFailure = await recordsOf(workflow.id);

		await reconciler.reconcile('reconcile');

		expect(await recordsOf(workflow.id)).toBe(recordsAfterFailure);
	});

	test('the due retry finishes the move after a failed removal', async () => {
		const oldOwner = await createTeamProject();
		const newOwner = await createTeamProject();
		const workflow = await movedWorkflow(oldOwner, newOwner, [triggerNode('a')]);
		fixture.closeFailure = UNREACHABLE;
		await reconciler.reconcile('reconcile');
		fixture.closeFailure = undefined;

		await retryDue(workflow.id);

		expect({
			removedAs: removedAs(),
			armed: armed(workflow.id),
			mapping: await mappingOf(workflow.id),
		}).toEqual({
			removedAs: [oldOwner.id],
			armed: ARMED_AS(newOwner, ['node-a']),
			mapping: MAPPING_IN(newOwner),
		});
	});
});
