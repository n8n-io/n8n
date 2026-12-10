/**
 * Pins the `executionAdmission` host wiring on every way an engine v1 run can start.
 *
 * A refused run must leave no execution row and no ledger row, and must not reach the
 * `workflow.preExecute` hook. A run that already has a row must not be evaluated again.
 */
import { CacheService } from '@n8n/backend-services';
import {
	createActiveWorkflow,
	createTeamProject,
	createWorkflow,
	createWorkflowWithHistory,
	getWorkflowSharing,
	setActiveVersion,
	testDb,
} from '@n8n/backend-test-utils';
import {
	ExecutionRepository,
	PollerStateRepository,
	ProjectRepository,
	WebhookRepository,
	WorkflowPublishedVersionRepository,
	WorkflowRepository,
	type IWorkflowDb,
	type User,
} from '@n8n/db';
import type {
	ExecutionAdmissionContext,
	PolicyCheckResult,
	RegisteredPolicyCheck,
} from '@n8n/decorators';
import { PolicyCheck, PolicyCheckMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { createDispatchReporter } from '@n8n/scheduler';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import {
	createRunExecutionData,
	type IExecuteResponsePromiseData,
	type INode,
	type IWorkflowBase,
	type WorkflowExecuteMode,
} from 'n8n-workflow';
import { agent as testAgent } from 'supertest';
import { v4 as uuid } from 'uuid';
import type { MockInstance } from 'vitest';

import { claimAllLedgerRows } from '@n8n/backend-module-execution-ledger/testing';
import { ActiveExecutions } from '@/active-executions';
import { ExternalHooks } from '@/external-hooks';
import { PolicyCheckFailedError } from '@/policy/policy-check-failed.error';
import { POLICY_REFUSAL_CODE } from '@/policy/policy-refusal-response.error';
import { PolicyViolationError } from '@/policy/policy-violation.error';
import { JobProcessor } from '@/scaling/job-processor';
import type { Job } from '@/scaling/scaling.types';
import { SCHEDULE_TRIGGER_TASK_TYPE } from '@/scheduling/schedule-trigger-node/schedule-trigger-task';
import { ScheduleTriggerTaskHandler } from '@/scheduling/schedule-trigger-node/schedule-trigger-task-handler';
import { getBase } from '@/workflow-execute-additional-data';
import { WebhookServer } from '@/webhooks/webhook-server';
import { WorkflowRunner } from '@/workflow-runner';
import { TriggerExecutionContextFactory } from '@/workflows/triggers/trigger-execution-context.factory';
import { WorkflowExecutionService } from '@/workflows/workflow-execution.service';

import { createdExecutionWithStatus, createWaitingExecution } from '../shared/db/executions';
import { createOwnerWithApiKey } from '../shared/db/users';
import { admissionFor } from '@test/admission';
import type { SuperAgentTest } from '../shared/types';
import * as utils from '../shared/utils/';
import { loadNodesFromDist } from '../shared/utils/node-types-data';
import {
	createParentWorkflowFixture,
	createSimpleWorkflowFixture,
	createSubWorkflowFixture,
} from '../shared/workflow-fixtures';
import { executionsEndpoints } from '@test-integration/endpoint-groups/executions';
import { publicApiEndpoints } from '@test-integration/endpoint-groups/public-api';
import { workflowsEndpoints } from '@test-integration/endpoint-groups/workflows';

const CHECK_ID = 'test-execution-admission-deny';
const VIOLATION_KIND = 'test-execution-admission-denied';

const deniedMessage = (workflowId: string) => `Admitting workflow ${workflowId} is blocked`;

// The decorator registers the check once per process, so each test names what it denies.
const deniedWorkflowIds = new Set<string>();
const resettingWorkflowIds = new Set<string>();
const RESETS_AT = '2099-01-01T00:00:00.000Z';
const seenContexts: ExecutionAdmissionContext[] = [];
let checkThrows = false;

@PolicyCheck()
class ExecutionAdmissionDenyCheck implements RegisteredPolicyCheck {
	readonly id = CHECK_ID;

	async onExecutionAdmission(context: ExecutionAdmissionContext): Promise<PolicyCheckResult> {
		seenContexts.push(context);

		if (checkThrows) throw new Error('check is broken');

		const { id } = context.artifact;

		if (!deniedWorkflowIds.has(id)) return { violations: [] };

		return {
			violations: [
				{
					kind: VIOLATION_KIND,
					checkId: this.id,
					message: deniedMessage(id),
					subject: id,
					subjectType: 'workflow',
					scope: 'project',
					projectId: context.projectId ?? undefined,
					...(resettingWorkflowIds.has(id) ? { resetsAt: RESETS_AT } : {}),
				},
			],
		};
	}
}

// `endpointGroups` makes `setupTestServer` initialize the modules. Without it nothing is enforced.
const testServer = utils.setupTestServer({
	endpointGroups: [workflowsEndpoints, executionsEndpoints, publicApiEndpoints],
	modules: ['policy-infrastructure', 'execution-ledger'],
});

let owner: User;
let authOwnerAgent: SuperAgentTest;
let publicApiAgent: SuperAgentTest;
let executionRepository: ExecutionRepository;
let workflowRunner: WorkflowRunner;
let workflowExecutionService: WorkflowExecutionService;
// Stands in for a registered hook, so a refusal can prove it stopped the run before the hook.
const preExecuteHook = vi.fn<() => void>();
// A row that is saved and then deleted still ends at zero rows, so watch the save itself.
let addExecution: MockInstance<ActiveExecutions['add']>;

beforeAll(async () => {
	// The allowed cases would pass with an unregistered check, so prove that it is registered.
	expect(Container.get(PolicyCheckMetadata).getClasses()).toContain(ExecutionAdmissionDenyCheck);

	owner = await createOwnerWithApiKey();
	authOwnerAgent = testServer.authAgentFor(owner);
	publicApiAgent = testServer.publicApiAgentFor(owner);

	await utils.initNodeTypes(
		loadNodesFromDist([
			'n8n-nodes-base.manualTrigger',
			'n8n-nodes-base.executeWorkflow',
			'n8n-nodes-base.executeWorkflowTrigger',
			'n8n-nodes-base.errorTrigger',
			'n8n-nodes-base.stopAndError',
			'n8n-nodes-base.webhook',
		]),
	);
	await utils.initBinaryDataService();

	executionRepository = Container.get(ExecutionRepository);
	workflowRunner = Container.get(WorkflowRunner);
	workflowExecutionService = Container.get(WorkflowExecutionService);
});

beforeEach(async () => {
	deniedWorkflowIds.clear();
	resettingWorkflowIds.clear();
	seenContexts.length = 0;
	checkThrows = false;

	await testDb.truncate(['ExecutionEntity', 'WorkflowEntity', 'SharedWorkflow']);
	await claimAllLedgerRows();

	preExecuteHook.mockClear();
	const externalHooks = Container.get(ExternalHooks);
	vi.spyOn(externalHooks, 'hasHook').mockImplementation((name) => name === 'workflow.preExecute');
	vi.spyOn(externalHooks, 'run').mockImplementation(async (name) => {
		if (name === 'workflow.preExecute') preExecuteHook();
	});
	addExecution = vi.spyOn(Container.get(ActiveExecutions), 'add');
});

afterEach(() => {
	vi.restoreAllMocks();
});

const createOwnedWorkflow = async (name: string, fixture: object = createSimpleWorkflowFixture()) =>
	await createWorkflow({ name, ...fixture } as unknown as IWorkflowDb, owner);

const createDeniedWorkflow = async (name: string, fixture?: object) => {
	const workflow = await createOwnedWorkflow(name, fixture);
	deniedWorkflowIds.add(workflow.id);
	return workflow;
};

/** Trigger -> Stop and Error, so a run ends as `error` and can be retried. */
const createFailingWorkflowFixture = () => ({
	nodes: [
		{
			parameters: {},
			type: 'n8n-nodes-base.manualTrigger',
			typeVersion: 1,
			position: [0, 0],
			id: uuid(),
			name: 'Trigger',
		},
		{
			parameters: { errorMessage: 'Expected failure' },
			type: 'n8n-nodes-base.stopAndError',
			typeVersion: 1,
			position: [200, 0],
			id: uuid(),
			name: 'Stop and Error',
		},
	],
	connections: {
		Trigger: { main: [[{ node: 'Stop and Error', type: 'main', index: 0 }]] },
	},
});

const createErrorWorkflowFixture = () => ({
	nodes: [
		{
			parameters: {},
			type: 'n8n-nodes-base.errorTrigger',
			typeVersion: 1,
			position: [0, 0],
			id: uuid(),
			name: 'Error Trigger',
		},
	],
	connections: {},
});

const startRun = async (workflow: IWorkflowBase, executionMode: WorkflowExecuteMode) =>
	await workflowRunner.run(
		{ workflowData: workflow, executionMode, executionData: createRunExecutionData({}) },
		true,
	);

const triggerNode = (workflow: IWorkflowBase) => workflow.nodes[0] as INode;

async function waitForStatus(
	where: { id: string } | { workflowId: string },
	statuses: string[],
	timeout = 20000,
) {
	const start = Date.now();

	while (Date.now() - start < timeout) {
		const execution = await executionRepository.findOne({ where, order: { createdAt: 'DESC' } });
		if (execution && statuses.includes(execution.status)) return execution;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}

	throw new Error(
		`No execution matching ${JSON.stringify(where)} reached [${statuses.join(', ')}] within ${timeout}ms`,
	);
}

const refusal = (workflowId: string) =>
	expect.objectContaining({
		message: deniedMessage(workflowId),
		violations: [expect.objectContaining({ kind: VIOLATION_KIND, subject: workflowId })],
	});

async function expectNoRun(workflowId: string) {
	expect(await executionRepository.countBy({ workflowId })).toBe(0);
	expect((await claimAllLedgerRows()).filter((row) => row.entityId === workflowId)).toEqual([]);
	expect(preExecuteHook).not.toHaveBeenCalled();
	expect(addExecution).not.toHaveBeenCalled();
}

const contextFor = (workflowId: string) =>
	seenContexts.find((context) => context.artifact.id === workflowId);

describe('trigger', () => {
	test('refuses the run and stores nothing', async () => {
		const workflow = await createDeniedWorkflow('Trigger');

		await expect(
			workflowExecutionService.runWorkflow(
				workflow,
				triggerNode(workflow),
				[[{ json: {} }]],
				await getBase({ workflowId: workflow.id }),
				'trigger',
			),
		).rejects.toBeInstanceOf(PolicyViolationError);

		await expectNoRun(workflow.id);
	});

	test('gives the check the run facts and then runs the hook', async () => {
		const workflow = await createOwnedWorkflow('Trigger allowed');

		const executionId = await workflowExecutionService.runWorkflow(
			workflow,
			triggerNode(workflow),
			[[{ json: {} }]],
			await getBase({ workflowId: workflow.id }),
			'trigger',
		);

		const execution = await waitForStatus({ id: executionId }, ['success', 'error']);
		const [sharing] = await getWorkflowSharing(workflow);

		expect(execution.status).toBe('success');
		expect(preExecuteHook).toHaveBeenCalledTimes(1);
		expect(seenContexts).toEqual([
			{
				artifact: { kind: 'workflow', id: workflow.id, name: 'Trigger allowed' },
				projectId: sharing.projectId,
				projectType: 'personal',
				mode: 'trigger',
				source: null,
				engine: 'v1',
			},
		]);
	});
});

describe('schedule', () => {
	test('refuses the run and stores nothing', async () => {
		const workflow = await createDeniedWorkflow('Schedule');

		await expect(
			workflowExecutionService.runWorkflow(
				workflow,
				triggerNode(workflow),
				[[{ json: {} }]],
				await getBase({ workflowId: workflow.id }),
				'trigger',
				undefined,
				`schedule:${workflow.id}:1`,
			),
		).rejects.toBeInstanceOf(PolicyViolationError);

		await expectNoRun(workflow.id);
	});

	test('skips the occurrence of a durable schedule without an error', async () => {
		const workflow = await createDeniedWorkflow('Durable schedule');
		vi.spyOn(Container.get(WorkflowRepository), 'isActive').mockResolvedValue(true);
		vi.spyOn(
			Container.get(TriggerExecutionContextFactory),
			'findPublishedWorkflowData',
		).mockResolvedValue(workflow);
		const onDispatch = vi.fn();
		const scheduledFor = new Date();

		await Container.get(ScheduleTriggerTaskHandler).execute(
			{
				id: 'task-1',
				jobId: 1,
				taskType: SCHEDULE_TRIGGER_TASK_TYPE,
				payload: { workflowId: workflow.id, nodeId: triggerNode(workflow).id },
				scheduledFor,
				runAt: scheduledFor,
				status: 'running',
				attempts: 0,
				maxAttempts: 5,
				timeoutSeconds: 300,
				leaseEpoch: 1,
			},
			createDispatchReporter(onDispatch),
		);

		expect(onDispatch).not.toHaveBeenCalled();
		await expectNoRun(workflow.id);
	});
});

describe('poll', () => {
	const STORED_CURSOR = { lastSeen: 1 };
	const POLLED_CURSOR = { lastSeen: 2 };

	const runPoll = async (workflow: IWorkflowBase, pollIsBounded: boolean) => {
		const node = triggerNode(workflow);
		await Container.get(PollerStateRepository).getOrCreateCursor(
			workflow.id,
			node.id,
			STORED_CURSOR,
			{},
		);
		const responsePromise = createDeferredPromise<IExecuteResponsePromiseData>();
		const response = responsePromise.promise.catch((error: unknown) => error);

		const executionId = await workflowExecutionService.runPolledWorkflow(
			workflow,
			node,
			[[{ json: {} }]],
			await getBase({ workflowId: workflow.id }),
			'trigger',
			POLLED_CURSOR,
			responsePromise,
			undefined,
			'response',
			pollIsBounded,
		);

		return {
			executionId,
			response,
			cursor: await Container.get(PollerStateRepository).findCursor(workflow.id, node.id),
		};
	};

	test('drops the refused items and advances the cursor', async () => {
		const workflow = await createDeniedWorkflow('Poll');

		const { executionId, response, cursor } = await runPoll(workflow, false);

		expect(executionId).toBeUndefined();
		expect(cursor).toEqual(POLLED_CURSOR);
		expect(await response).toEqual(refusal(workflow.id));
		await expectNoRun(workflow.id);
	});

	test('keeps the cursor of a refused poll that fetches in bounded batches', async () => {
		const workflow = await createDeniedWorkflow('Bounded poll');

		const { executionId, response, cursor } = await runPoll(workflow, true);

		expect(executionId).toBeUndefined();
		expect(cursor).toEqual(STORED_CURSOR);
		expect(await response).toEqual(refusal(workflow.id));
		await expectNoRun(workflow.id);
	});

	test('keeps the cursor when the check fails', async () => {
		checkThrows = true;
		const workflow = await createOwnedWorkflow('Poll with broken check');
		const node = triggerNode(workflow);
		await Container.get(PollerStateRepository).getOrCreateCursor(
			workflow.id,
			node.id,
			STORED_CURSOR,
			{},
		);

		await expect(
			workflowExecutionService.runPolledWorkflow(
				workflow,
				node,
				[[{ json: {} }]],
				await getBase({ workflowId: workflow.id }),
				'trigger',
				POLLED_CURSOR,
			),
		).rejects.toBeInstanceOf(PolicyCheckFailedError);

		expect(await Container.get(PollerStateRepository).findCursor(workflow.id, node.id)).toEqual(
			STORED_CURSOR,
		);
		await expectNoRun(workflow.id);
	});

	test('evaluates an admitted poll one time', async () => {
		const workflow = await createOwnedWorkflow('Poll allowed');
		await Container.get(PollerStateRepository).getOrCreateCursor(
			workflow.id,
			triggerNode(workflow).id,
			{},
			{},
		);

		const executionId = await workflowExecutionService.runPolledWorkflow(
			workflow,
			triggerNode(workflow),
			[[{ json: {} }]],
			await getBase({ workflowId: workflow.id }),
			'trigger',
			{ lastSeen: 1 },
		);

		await waitForStatus({ id: executionId! }, ['success', 'error']);

		expect(seenContexts).toHaveLength(1);
	});
});

describe.each(['webhook', 'cli'] as const)('%s', (mode) => {
	test('refuses the run and stores nothing', async () => {
		const workflow = await createDeniedWorkflow(`Mode ${mode}`);

		await expect(startRun(workflow, mode)).rejects.toEqual(refusal(workflow.id));

		await expectNoRun(workflow.id);
		expect(contextFor(workflow.id)?.mode).toBe(mode);
	});
});

describe('manual run from the editor', () => {
	test('refuses the request and stores nothing', async () => {
		const workflow = await createDeniedWorkflow('Manual');

		const response = await authOwnerAgent
			.post(`/workflows/${workflow.id}/run`)
			.send({ triggerToStartFrom: { name: 'Trigger' } })
			.expect(403);

		expect(response.body.message).toBe(deniedMessage(workflow.id));
		await expectNoRun(workflow.id);
	});
});

describe('retry', () => {
	const createFailedRun = async () => {
		const workflow = await createOwnedWorkflow('Retry', createFailingWorkflowFixture());
		const response = await authOwnerAgent
			.post(`/workflows/${workflow.id}/run`)
			.send({ triggerToStartFrom: { name: 'Trigger' } })
			.expect(200);
		const executionId = response.body.data.executionId as string;
		await waitForStatus({ id: executionId }, ['error']);
		await claimAllLedgerRows();
		preExecuteHook.mockClear();
		addExecution.mockClear();
		seenContexts.length = 0;
		deniedWorkflowIds.add(workflow.id);

		return { workflow, executionId };
	};

	const expectNoRetry = async (workflowId: string) => {
		expect(await executionRepository.countBy({ workflowId })).toBe(1);
		expect(await claimAllLedgerRows()).toEqual([]);
		expect(preExecuteHook).not.toHaveBeenCalled();
		expect(addExecution).not.toHaveBeenCalled();
		expect(contextFor(workflowId)?.mode).toBe('retry');
	};

	test('evaluates a retry from the executions list as a new run', async () => {
		const { workflow, executionId } = await createFailedRun();

		await authOwnerAgent.post(`/executions/${executionId}/retry`).expect(403);

		await expectNoRetry(workflow.id);
	});

	test('evaluates a retry from the public API as a new run', async () => {
		const { workflow, executionId } = await createFailedRun();

		await publicApiAgent.post(`/executions/${executionId}/retry`).expect(403);

		await expectNoRetry(workflow.id);
	});

	test.each([
		['the executions list', () => authOwnerAgent],
		['the public API', () => publicApiAgent],
	])('answers 429 with Retry-After from %s when the refusal resets', async (_label, agent) => {
		const { workflow, executionId } = await createFailedRun();
		resettingWorkflowIds.add(workflow.id);

		const response = await agent().post(`/executions/${executionId}/retry`).expect(429);

		expect(response.headers['retry-after']).toMatch(/^\d+$/);
		expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
		expect(response.body.message).toBe(deniedMessage(workflow.id));
		await expectNoRetry(workflow.id);
	});
});

describe('live webhook', () => {
	let webhookAgent: SuperAgentTest;

	beforeAll(async () => {
		await Container.get(CacheService).init();
		const server = new WebhookServer();
		await server.start();
		webhookAgent = testAgent(server.app) as unknown as SuperAgentTest;
	});

	const createWebhookWorkflow = async () => {
		const webhookPath = uuid();
		const node: INode = {
			id: uuid(),
			name: 'Webhook',
			type: 'n8n-nodes-base.webhook',
			typeVersion: 2,
			position: [0, 0],
			webhookId: webhookPath,
			parameters: {
				httpMethod: 'POST',
				path: webhookPath,
				responseMode: 'onReceived',
				options: {},
			},
		};
		const workflow = await createWorkflowWithHistory(
			{ name: 'Live webhook', active: true, nodes: [node], connections: {} },
			owner,
		);
		await setActiveVersion(workflow.id, workflow.versionId);
		await Container.get(WorkflowPublishedVersionRepository).setPublishedVersion(
			workflow.id,
			workflow.versionId,
		);
		await Container.get(WebhookRepository).insert({
			workflowId: workflow.id,
			webhookPath,
			method: 'POST',
			node: node.name,
		});

		return { workflow, call: async () => await webhookAgent.post(`/webhook/${webhookPath}`) };
	};

	test('answers 403 with the message, and no internal identifier', async () => {
		const { workflow, call } = await createWebhookWorkflow();
		deniedWorkflowIds.add(workflow.id);

		const response = await call();

		expect(response.status).toBe(403);
		expect(response.body.message).toBe(deniedMessage(workflow.id));
		expect(response.headers['retry-after']).toBeUndefined();
		expect(response.body.meta).toEqual({ code: POLICY_REFUSAL_CODE });
		expect(JSON.stringify(response.body)).not.toContain('projectId');
		await expectNoRun(workflow.id);
	});

	test('answers 429 with Retry-After when the refusal resets', async () => {
		const { workflow, call } = await createWebhookWorkflow();
		deniedWorkflowIds.add(workflow.id);
		resettingWorkflowIds.add(workflow.id);

		const response = await call();

		expect(response.status).toBe(429);
		expect(response.body.message).toBe(deniedMessage(workflow.id));
		expect(response.headers['retry-after']).toMatch(/^\d+$/);
		expect(response.body.meta).toEqual({ code: POLICY_REFUSAL_CODE });
		await expectNoRun(workflow.id);
	});

	test('answers 503 when the check fails, without naming the enforcement point', async () => {
		const { workflow, call } = await createWebhookWorkflow();
		checkThrows = true;

		const response = await call();

		expect(response.status).toBe(503);
		expect(response.body.message).toEqual(expect.any(String));
		expect(JSON.stringify(response.body)).not.toContain('executionAdmission');
		expect(response.body.meta).toEqual({ code: POLICY_REFUSAL_CODE });
		expect(await executionRepository.countBy({ workflowId: workflow.id })).toBe(0);
	});
});

describe('sub-workflow', () => {
	test('refuses the child, stores no child run and fails the parent', async () => {
		// A team project, so a check that got the parent's project would fail.
		const childProject = await createTeamProject('Child project', owner);
		const child = await createWorkflow(
			{
				name: 'Child',
				...createSubWorkflowFixture(),
				settings: { callerPolicy: 'any' },
			} as unknown as IWorkflowDb,
			childProject,
		);
		deniedWorkflowIds.add(child.id);
		const parent = await createOwnedWorkflow('Parent', createParentWorkflowFixture(child.id));

		const response = await authOwnerAgent
			.post(`/workflows/${parent.id}/run`)
			.send({ triggerToStartFrom: { name: 'Trigger' } })
			.expect(200);

		const parentExecutionId = response.body.data.executionId as string;
		const parentExecution = await waitForStatus({ id: parentExecutionId }, ['error', 'success']);

		expect(parentExecution.status).toBe('error');
		expect(contextFor(child.id)).toMatchObject({
			projectId: childProject.id,
			projectType: 'team',
			mode: 'integrated',
		});
		expect(await executionRepository.countBy({ workflowId: child.id })).toBe(0);
		expect((await claimAllLedgerRows()).filter((row) => row.entityId === child.id)).toEqual([]);
		// The hook ran for the parent only.
		expect(preExecuteHook).toHaveBeenCalledTimes(1);
	});
});

describe('error workflow', () => {
	test('refuses the run and stores nothing', async () => {
		const failed = await createOwnedWorkflow('Failed workflow');
		const errorWorkflow = await createActiveWorkflow(
			{
				name: 'Error workflow',
				...createErrorWorkflowFixture(),
				settings: { callerPolicy: 'any' },
			} as unknown as IWorkflowDb,
			owner,
		);
		deniedWorkflowIds.add(errorWorkflow.id);
		const [sharing] = await getWorkflowSharing(failed);
		const project = await Container.get(ProjectRepository).findOneByOrFail({
			id: sharing.projectId,
		});

		await workflowExecutionService.executeErrorWorkflow(
			errorWorkflow.id,
			{ workflow: { id: failed.id, name: failed.name } },
			project,
		);

		expect(contextFor(errorWorkflow.id)?.mode).toBe('error');
		await expectNoRun(errorWorkflow.id);
	});
	test("evaluates the error workflow in its own project, not the failed workflow's", async () => {
		const failedProject = await createTeamProject('Failed project', owner);
		const failed = await createWorkflow(
			{ name: 'Failed elsewhere', ...createSimpleWorkflowFixture() } as unknown as IWorkflowDb,
			failedProject,
		);
		const errorWorkflow = await createActiveWorkflow(
			{
				name: 'Error workflow elsewhere',
				...createErrorWorkflowFixture(),
				settings: { callerPolicy: 'any' },
			} as unknown as IWorkflowDb,
			owner,
		);
		deniedWorkflowIds.add(errorWorkflow.id);
		const [errorSharing] = await getWorkflowSharing(errorWorkflow);

		await workflowExecutionService.executeErrorWorkflow(
			errorWorkflow.id,
			{ workflow: { id: failed.id, name: failed.name } },
			failedProject,
		);

		expect(contextFor(errorWorkflow.id)).toMatchObject({
			projectId: errorSharing.projectId,
			projectType: 'personal',
		});
		expect(errorSharing.projectId).not.toBe(failedProject.id);
	});
});

describe('a run that already has an execution row', () => {
	test('does not evaluate a Wait resume', async () => {
		const workflow = await createDeniedWorkflow('Wait resume');
		const waiting = await createWaitingExecution(workflow);

		await workflowRunner.run(
			{
				workflowData: workflow,
				executionMode: 'trigger',
				executionData: createRunExecutionData({}),
			},
			false,
			undefined,
			{ executionId: waiting.id, expectedStatus: 'waiting' },
		);

		await waitForStatus({ id: waiting.id }, ['success', 'error']);

		expect(seenContexts).toEqual([]);
	});

	test('does not evaluate the claim of a row at `new`', async () => {
		const workflow = await createDeniedWorkflow('Claim');
		const created = await createdExecutionWithStatus(workflow, 'new');

		await workflowRunner.run(
			{
				workflowData: workflow,
				executionMode: 'trigger',
				executionData: createRunExecutionData({}),
			},
			false,
			undefined,
			{ executionId: created.id, expectedStatus: 'new' },
		);

		await waitForStatus({ id: created.id }, ['success', 'error']);

		expect(seenContexts).toEqual([]);
	});

	test('does not evaluate a job on a worker', async () => {
		const workflow = await createOwnedWorkflow('Worker');
		const executionId = await Container.get(ActiveExecutions).addNewRun(
			{
				workflowData: workflow,
				executionMode: 'trigger',
				executionData: createRunExecutionData({}),
			},
			await admissionFor(workflow.id),
		);
		deniedWorkflowIds.add(workflow.id);

		// A literal, because an auto-mock returns a function for every unset job property.
		await Container.get(JobProcessor).processJob({
			id: `job-${executionId}`,
			data: { executionId, workflowId: workflow.id, loadStaticData: false },
			progress: vi.fn(),
		} as unknown as Job);

		await waitForStatus({ id: executionId }, ['success', 'error']);

		expect(seenContexts).toEqual([]);
	});
});

describe('when the check fails', () => {
	test('blocks the run and stores nothing', async () => {
		checkThrows = true;
		const workflow = await createOwnedWorkflow('Broken check');

		await expect(startRun(workflow, 'trigger')).rejects.toBeInstanceOf(PolicyCheckFailedError);

		await expectNoRun(workflow.id);
	});
});
