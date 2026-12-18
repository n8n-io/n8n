// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type { Logger } from '@n8n/backend-common';
import type { IExecutionResponse, User } from '@n8n/db';
import type { INode, IRunExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import { NodesConfig, type InstanceAiConfig } from '@n8n/config';

import type { CredentialTypes } from '@/credential-types';
import type { DynamicCredentialsProxy } from '@/credentials/dynamic-credentials-proxy';
import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type { CredentialsPermissionChecker } from '@/executions/pre-execution-checks/credentials-permission-checker';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import { NodeTypes } from '@/node-types';
import type { UserService } from '@/services/user.service';
import { WorkflowValidationService } from '@/workflows/workflow-validation.service';
import { loadNodesFromDist } from '@test-integration/utils/node-types-data';

import {
	findWorkflowTrigger,
	toUnpublishedWorkflowsReminderStatus,
	type DecidingTestRun,
} from '../unpublished-workflows-reminder-eligibility';
import type {
	UnpublishedWorkflowsReminderRepository,
	TestRunRow,
	UnpublishedWorkflowRow,
} from '../unpublished-workflows-reminder.repository';
import { UnpublishedWorkflowsReminderService } from '../unpublished-workflows-reminder.service';

const node = (type: string, name = type, extra: Partial<INode> = {}): INode => ({
	id: name,
	name,
	type,
	typeVersion: 1,
	position: [0, 0],
	parameters: {},
	...extra,
});

const realNodes = loadNodesFromDist([
	'n8n-nodes-base.scheduleTrigger',
	'n8n-nodes-base.manualTrigger',
	'n8n-nodes-base.set',
	'n8n-nodes-base.gmail',
]);

function makeRealNodeTypes(): NodeTypes {
	const loader = {
		recognizesNode: (name: string) => name in realNodes,
		getNode: (name: string) => realNodes[name],
		loadedNodes: {},
		excludeNodes: [],
	};
	return new NodeTypes(
		mock(),
		loader as never,
		new NodeSoftExcludeService(mock(), new NodesConfig()),
	);
}

const manual = node('n8n-nodes-base.manualTrigger', 'Manual');
const schedule = node('n8n-nodes-base.scheduleTrigger', 'Every day');
const set = node('n8n-nodes-base.set', 'Set');

describe('findWorkflowTrigger', () => {
	it('prefers a real trigger over a manual trigger', () => {
		expect(findWorkflowTrigger([manual, schedule, set])).toEqual({
			name: 'Every day',
			isReal: true,
		});
	});

	it('ignores disabled triggers and triggers that never start a workflow on their own', () => {
		expect(
			findWorkflowTrigger([
				node('n8n-nodes-base.scheduleTrigger', 'Off', { disabled: true }),
				node('n8n-nodes-base.executeWorkflowTrigger', 'Sub'),
				set,
			]),
		).toBeUndefined();
	});

	// Error workflows run without a publish. The legacy Start and the removed Manual Chat Trigger
	// cannot start a published workflow.
	it.each([
		'n8n-nodes-base.errorTrigger',
		'n8n-nodes-base.start',
		'@n8n/n8n-nodes-langchain.manualChatTrigger',
	])('ignores %s as a trigger', (type) => {
		expect(findWorkflowTrigger([node(type, 'Trigger'), set])).toBeUndefined();
	});
});

describe('toUnpublishedWorkflowsReminderStatus', () => {
	const real = { name: 'T', isReal: true };
	const manualOnly = { name: 'T', isReal: false };
	const run = (overrides: Partial<DecidingTestRun> = {}): DecidingTestRun => ({
		status: 'success',
		isFull: true,
		testedCurrentVersion: true,
		testedAt: new Date('2026-11-20T10:00:00.000Z'),
		usedPinData: false,
		...overrides,
	});

	it('is ready only for a passed full run of the current version without pinned data', () => {
		expect(toUnpublishedWorkflowsReminderStatus(run(), real, false)).toBe('ready');
	});

	it.each([
		['only single steps ran', run({ isFull: false }), false],
		['the workflow changed after the run', run({ testedCurrentVersion: false }), false],
		['the workflow has pinned data', run(), true],
	])('needs a full test when %s', (_, deciding, hasPinData) => {
		expect(toUnpublishedWorkflowsReminderStatus(deciding, real, hasPinData)).toBe('needsTest');
	});

	it('is manual only for a passed full run of the current version without pinned data', () => {
		expect(toUnpublishedWorkflowsReminderStatus(run(), manualOnly, false)).toBe('manualOnly');
	});

	it('needs a full test with a manual trigger when only single steps ran', () => {
		expect(toUnpublishedWorkflowsReminderStatus(run({ isFull: false }), manualOnly, false)).toBe(
			'needsTest',
		);
	});

	it.each(['error', 'crashed'] as const)('is failed for a %s run', (status) => {
		expect(toUnpublishedWorkflowsReminderStatus(run({ status, isFull: false }), real, false)).toBe(
			'failed',
		);
	});
});

describe('UnpublishedWorkflowsReminderService', () => {
	const repository = mock<UnpublishedWorkflowsReminderRepository>();
	const executionPersistence = mock<ExecutionPersistence>();
	const userService = mock<UserService>();

	/** The real node types, so the Publish check runs the real credential rules of each node. */
	const nodeTypes = makeRealNodeTypes();
	const workflowValidationService = new WorkflowValidationService(
		mock(),
		mock(),
		mock<DynamicCredentialsProxy>(),
		mock<CredentialTypes>(),
		mock<CredentialsPermissionChecker>(),
	);
	const services = [workflowValidationService, nodeTypes] as const;

	const logger = mock<Logger>();
	const service = new UnpublishedWorkflowsReminderService(
		logger,
		repository,
		executionPersistence,
		userService,
		mock<InstanceAiConfig>({ unpublishedWorkflowsReminderIntervalMinutes: 3 * 24 * 60 }),
		...services,
	);
	const user = mock<User>({ id: 'user-1', settings: {} });
	const candidates = async () => (await service.findCandidates(user, 'project-1')).workflows;

	/** A workflow of a trigger connected to one step. */
	const workflow = (
		id: string,
		[trigger, step]: [INode, INode],
		extra: Partial<UnpublishedWorkflowRow> = {},
	): UnpublishedWorkflowRow => ({
		id,
		name: `Workflow ${id}`,
		nodes: [trigger, step],
		connections: { [trigger.name]: { main: [[{ node: step.name, type: 'main', index: 0 }]] } },
		updatedAt: new Date('2026-11-20T10:00:00.000Z'),
		versionId: 'v1',
		pinData: null,
		...extra,
	});

	const testRun = (id: string, overrides: Partial<TestRunRow> = {}): TestRunRow => ({
		id,
		status: 'success',
		mode: 'manual',
		workflowVersionId: 'v1',
		createdAt: new Date('2026-11-20T09:59:00.000Z'),
		stoppedAt: new Date('2026-11-20T10:00:00.000Z'),
		...overrides,
	});

	const executionData = (data: Partial<IRunExecutionData>) =>
		({ id: 'run', data }) as unknown as IExecutionResponse;
	const fullRun = executionData({ startData: {} });
	const stepRun = executionData({
		startData: { destinationNode: { nodeName: 'Set', mode: 'inclusive' } },
	});

	beforeEach(() => {
		vi.resetAllMocks();
		repository.isPersonalProjectOf.mockResolvedValue(true);
	});

	it('returns the activation status of the user, also when the modal opened recently', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([]);
		const activated = mock<User>({ id: 'user-2', settings: { userActivated: true } });
		const shownToday = mock<User>({
			id: 'user-3',
			settings: {
				userActivated: true,
				unpublishedWorkflowsReminder: { lastShownAt: Date.now(), shownWorkflowIds: [] },
			},
		});

		expect(await service.findCandidates(activated, 'project-1')).toEqual({
			workflows: [],
			userActivated: true,
		});
		expect(await service.findCandidates(shownToday, 'project-1')).toEqual({
			workflows: [],
			userActivated: true,
		});
	});

	it('uses the interval from the config, so a test instance can shorten it', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([]);
		const shortInterval = new UnpublishedWorkflowsReminderService(
			mock<Logger>(),
			repository,
			executionPersistence,
			userService,
			mock<InstanceAiConfig>({ unpublishedWorkflowsReminderIntervalMinutes: 2 }),
			...services,
		);
		const shownMinutesAgo = (minutes: number) =>
			mock<User>({
				id: 'user-5',
				settings: {
					unpublishedWorkflowsReminder: {
						lastShownAt: Date.now() - minutes * 60_000,
						shownWorkflowIds: [],
					},
				},
			});

		await shortInterval.findCandidates(shownMinutesAgo(1), 'project-1');
		expect(repository.findNeverPublishedTestedWorkflows).not.toHaveBeenCalled();

		await shortInterval.findCandidates(shownMinutesAgo(2), 'project-1');
		expect(repository.findNeverPublishedTestedWorkflows).toHaveBeenCalledTimes(1);
	});

	it('leaves out a workflow that has only a trigger, or only disabled nodes besides it', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('trigger-only', [schedule, node('n8n-nodes-base.stickyNote', 'Note')]),
			workflow('disabled-rest', [schedule, node('n8n-nodes-base.set', 'Off', { disabled: true })]),
		]);

		expect(await candidates()).toEqual([]);
		expect(repository.findLatestFinishedTestRuns).not.toHaveBeenCalled();
	});

	it('needs a full test when the workflow changed after its passed run or has pinned data', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('changed', [schedule, set], { versionId: 'v2' }),
			workflow('pinned', [schedule, set], { pinData: { Set: [{ json: {} }] } }),
		]);
		repository.findLatestFinishedTestRuns.mockImplementation(async (workflowId) => [
			testRun(`${workflowId}-run`),
		]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(fullRun);

		const result = await candidates();

		expect(result.map((candidate) => candidate.status)).toEqual(['needsTest', 'needsTest']);
	});

	it('skips single-step runs and uses the last full run', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('wf', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([
			testRun('partial', { status: 'error' }),
			testRun('full'),
		]);
		executionPersistence.findOneInWorkflows.mockImplementation(async (executionId) =>
			executionId === 'partial' ? stepRun : fullRun,
		);

		const [candidate] = await candidates();

		expect(candidate.status).toBe('ready');
	});

	it('finds one workflow of the project with its current status, for the Assistant hand-off', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('wf', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([testRun('run', { status: 'error' })]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(fullRun);

		const found = await service.findWorkflow('project-1', 'wf');

		expect(repository.findNeverPublishedTestedWorkflows).toHaveBeenCalledWith(
			'project-1',
			expect.any(Number),
			expect.anything(),
			['wf'],
		);
		expect(found?.status).toBe('failed');
	});

	it('needs a full test when a passed run is too large to read', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('wf', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([testRun('large')]);
		executionPersistence.findOneInWorkflows.mockResolvedValue({
			...fullRun,
			dataTooLargeToDisplay: true,
		} as unknown as IExecutionResponse);

		const [candidate] = await candidates();

		expect(candidate.status).toBe('needsTest');
	});

	it('uses the last single-step run when no full run is found', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('passed', [schedule, set]),
			workflow('failed', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockImplementation(async (workflowId) => [
			testRun(`${workflowId}-newest`, { status: workflowId === 'failed' ? 'error' : 'success' }),
			testRun(`${workflowId}-older`, { status: 'success' }),
		]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(stepRun);

		const result = await candidates();

		expect(result.map((candidate) => candidate.status)).toEqual(['needsTest', 'failed']);
	});

	// The Assistant stores its made-up trigger event and simulated steps as the run's pinned data.
	it.each([
		{ label: 'every step really ran', run: executionData({ startData: {} }), status: 'ready' },
		{
			label: 'only the trigger got a made-up event',
			run: executionData({
				startData: {},
				resultData: { runData: {}, pinData: { 'Every day': [{ json: {} }] } },
			}),
			status: 'ready',
		},
		{
			label: 'a step was simulated',
			run: executionData({
				startData: {},
				resultData: { runData: {}, pinData: { Set: [{ json: { simulated: true } }] } },
			}),
			status: 'needsTest',
		},
		{ label: 'its data cannot be read', run: undefined, status: 'needsTest' },
		{
			label: 'its data is too large to read',
			run: { ...fullRun, dataTooLargeToDisplay: true } as unknown as IExecutionResponse,
			status: 'needsTest',
		},
	] as const)(
		'an Assistant test run where $label makes the workflow $status',
		async ({ run, status }) => {
			repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
				workflow('wf', [schedule, set]),
			]);
			repository.findLatestFinishedTestRuns.mockResolvedValue([
				testRun('run', { mode: 'trigger' }),
			]);
			executionPersistence.findOneInWorkflows.mockResolvedValue(run);

			expect(await candidates()).toEqual([expect.objectContaining({ id: 'wf', status })]);
		},
	);

	it('tells the hand-off that a failed workflow starts with a manual trigger', async () => {
		const workflows = [workflow('manual', [manual, set]), workflow('scheduled', [schedule, set])];
		repository.findNeverPublishedTestedWorkflows.mockImplementation(
			async (_projectId, _limit, _options, ids) =>
				ids ? workflows.filter((candidate) => ids.includes(candidate.id)) : workflows,
		);
		repository.findLatestFinishedTestRuns.mockImplementation(async (workflowId) => [
			testRun(`${workflowId}-run`, { status: 'error' }),
		]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(fullRun);

		const manualWorkflow = await service.findWorkflow('project-1', 'manual');
		const scheduledWorkflow = await service.findWorkflow('project-1', 'scheduled');

		expect(manualWorkflow).toEqual(
			expect.objectContaining({ status: 'failed', startsWithManualTrigger: true }),
		);
		expect(scheduledWorkflow).toEqual(
			expect.objectContaining({ status: 'failed', startsWithManualTrigger: false }),
		);
		expect((await candidates())[0]).not.toHaveProperty('startsWithManualTrigger');
	});

	it('returns the shown workflows without the internal trigger detail', async () => {
		const shownTo = {
			id: 'user-1',
			settings: {
				unpublishedWorkflowsReminder: { lastShownAt: 1, shownWorkflowIds: ['b', 'gone', 'a'] },
			},
		} as User;
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('a', [manual, set]),
			workflow('b', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockImplementation(async (workflowId) => [
			testRun(`${workflowId}-run`),
		]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(fullRun);

		const shown = await service.findShownWorkflows(shownTo, 'project-1');

		expect(shown.map(({ id, status }) => ({ id, status }))).toEqual([
			{ id: 'b', status: 'ready' },
			{ id: 'a', status: 'manualOnly' },
		]);
		expect(shown[0]).not.toHaveProperty('startsWithManualTrigger');
	});

	it('counts a manual run without start data as a full run', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('wf', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([testRun('run')]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(executionData({}));

		const [candidate] = await candidates();

		expect(candidate.status).toBe('ready');
	});

	it('is not ready when the Publish check cannot run, for example for an unknown node', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('wf', [schedule, node('n8n-nodes-community.notInstalled', 'Unknown')]),
		]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([testRun('run')]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(fullRun);

		const [candidate] = await candidates();

		expect(candidate.status).toBe('needsTest');
		expect(logger.debug).toHaveBeenCalledWith(
			'Unpublished workflows reminder could not run the publish check',
			expect.objectContaining({ workflowId: 'wf' }),
		);
	});

	it('needs a test when the run used pinned data that is no longer on the workflow', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('wf', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([testRun('run')]);
		executionPersistence.findOneInWorkflows.mockResolvedValue(
			executionData({
				startData: {},
				resultData: { runData: {}, pinData: { Set: [{ json: {} }] } },
			}),
		);

		const [candidate] = await candidates();

		expect(candidate.status).toBe('needsTest');
	});

	it('stops reading run data after 15 reads in one request', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue(
			Array.from({ length: 5 }, (_, index) => workflow(`wf-${index}`, [schedule, set])),
		);
		repository.findLatestFinishedTestRuns.mockImplementation(async (workflowId) =>
			Array.from({ length: 5 }, (_, index) => testRun(`${workflowId}-${index}`)),
		);
		executionPersistence.findOneInWorkflows.mockResolvedValue(stepRun);

		await candidates();

		expect(executionPersistence.findOneInWorkflows).toHaveBeenCalledTimes(15);
		expect(executionPersistence.findOneInWorkflows).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			expect.objectContaining({ maxDataSizeBytes: 256 * 1024 }),
		);
	});

	it('leaves out a run whose data cannot be read', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([workflow('wf', [manual, set])]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([testRun('run')]);
		executionPersistence.findOneInWorkflows.mockRejectedValue(new Error('gone'));

		expect(await candidates()).toEqual([]);
	});

	// Publish blocks nodes that are not set up, so a passed run alone is not enough.
	describe('nodes without credentials', () => {
		// Gmail needs its credential only through a default parameter, which the check must fill in.
		const gmail = node('n8n-nodes-base.gmail', 'Gmail', {
			parameters: { resource: 'label', operation: 'getAll' },
		});
		const gmailWithCredential = {
			...gmail,
			credentials: { gmailOAuth2: { id: 'cred-gmail', name: 'My Gmail' } },
		};

		it.each([
			{
				label: 'an Assistant test with the credential',
				trigger: schedule,
				step: gmailWithCredential,
				mode: 'trigger',
				runStatus: 'success',
				status: 'ready',
			},
			{
				label: 'an Assistant test without the credential',
				trigger: schedule,
				step: gmail,
				mode: 'trigger',
				runStatus: 'success',
				status: 'needsTest',
			},
			{
				label: 'a manual workflow without the credential',
				trigger: manual,
				step: gmail,
				mode: 'manual',
				runStatus: 'success',
				status: 'needsTest',
			},
			{
				label: 'a failed run without the credential',
				trigger: schedule,
				step: gmail,
				mode: 'manual',
				runStatus: 'error',
				status: 'failed',
			},
		] as const)('$label is $status', async ({ trigger, step, mode, runStatus, status }) => {
			repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
				workflow('wf', [trigger, step]),
			]);
			repository.findLatestFinishedTestRuns.mockResolvedValue([
				testRun('run', { mode, status: runStatus }),
			]);
			executionPersistence.findOneInWorkflows.mockResolvedValue(fullRun);

			const [candidate] = await candidates();

			expect(candidate.status).toBe(status);
		});
	});
});
// EOF Experiment cleanup
