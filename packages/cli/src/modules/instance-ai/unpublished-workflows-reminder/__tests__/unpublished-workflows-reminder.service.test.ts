// Experiment cleanup (P-GROX-1813 unpublished workflows reminder)
import type { Logger } from '@n8n/backend-common';
import type { IExecutionResponse, User } from '@n8n/db';
import type { INode, IRunExecutionData } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';
import type { InstanceAiConfig } from '@n8n/config';

import type { ExecutionPersistence } from '@/executions/execution-persistence';
import type { UserService } from '@/services/user.service';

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

	it('is manual only for a passed run with a manual trigger', () => {
		expect(toUnpublishedWorkflowsReminderStatus(run({ isFull: false }), manualOnly, true)).toBe(
			'manualOnly',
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
	const service = new UnpublishedWorkflowsReminderService(
		mock<Logger>(),
		repository,
		executionPersistence,
		userService,
		mock<InstanceAiConfig>({ unpublishedWorkflowsReminderIntervalMinutes: 3 * 24 * 60 }),
	);
	const user = mock<User>({ id: 'user-1', settings: {} });
	const candidates = async () => (await service.findCandidates(user, 'project-1')).workflows;

	const workflow = (
		id: string,
		nodes: INode[],
		extra: Partial<UnpublishedWorkflowRow> = {},
	): UnpublishedWorkflowRow => ({
		id,
		name: `Workflow ${id}`,
		nodes,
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

	it('counts a run in a trigger mode as a full Assistant test without reading its data', async () => {
		repository.findNeverPublishedTestedWorkflows.mockResolvedValue([
			workflow('wf', [schedule, set]),
		]);
		repository.findLatestFinishedTestRuns.mockResolvedValue([testRun('run', { mode: 'trigger' })]);

		expect(await candidates()).toEqual([expect.objectContaining({ id: 'wf', status: 'ready' })]);
		expect(executionPersistence.findOneInWorkflows).not.toHaveBeenCalled();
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
});
// EOF Experiment cleanup
