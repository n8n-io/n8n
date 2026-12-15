import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import { ScheduledJobMisfirePolicy } from '@n8n/constants';
import type { ScheduledJob, ScheduledJobRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { AgentScheduledJobOwner } from '@/scheduling/agent-scheduled-job-owner';
import type { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';

import type { AgentTaskSnapshot } from '../../entities/agent-task-snapshot.entity';
import type { AgentTaskSnapshotRepository } from '../../repositories/agent-task-snapshot.repository';
import type { AgentRepository } from '../../repositories/agent.repository';
import { AGENT_TASK_TASK_TYPE } from '../agent-task-job';
import { AgentTaskJobRegistrar } from '../agent-task-job-registrar';

const AGENT_ID = 'agent-1';
const owner = (taskId: string) => ({
	ownerType: 'agent',
	ownerId: AGENT_ID,
	ownerMemberId: taskId,
});
const OWNER_REF = { ownerType: 'agent', ownerId: AGENT_ID };

describe('AgentTaskJobRegistrar', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const agentRepository = mock<AgentRepository>();
	const taskSnapshotRepository = mock<AgentTaskSnapshotRepository>();
	const scheduledJobRepository = mock<ScheduledJobRepository>();
	const provisioner = mock<DurableJobProvisioner>();
	// The real owner, because the assertions below are about the owner shape that it produces.
	const agentOwner = new AgentScheduledJobOwner(mock());

	const makeRegistrar = (scheduler: Partial<GlobalConfig['scheduler']> = {}) =>
		new AgentTaskJobRegistrar(
			logger,
			mock<GlobalConfig>({
				scheduler: {
					enabled: true,
					enabledForAgentTasks: true,
					ownerReconciliationBatchSize: 500,
					misfireGraceSeconds: 60,
					...scheduler,
				},
				generic: { timezone: 'UTC' },
			}),
			agentRepository,
			taskSnapshotRepository,
			scheduledJobRepository,
			provisioner,
			agentOwner,
		);

	const snapshot = (overrides: Partial<AgentTaskSnapshot> = {}): AgentTaskSnapshot =>
		mock<AgentTaskSnapshot>({
			versionId: 'version-1',
			taskId: 'task-1',
			enabled: true,
			cronExpression: '0 9 * * *',
			runAt: null,
			timezone: null,
			...overrides,
		});

	beforeEach(() => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		agentRepository.findActiveVersionId.mockResolvedValue('version-1');
		agentRepository.findPublishedAgentIds.mockResolvedValue([AGENT_ID]);
		taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([snapshot()]);
		scheduledJobRepository.findOwnerMemberIds.mockResolvedValue([]);
		scheduledJobRepository.findOwnerIds.mockResolvedValue([]);
		scheduledJobRepository.findManyByOwner.mockResolvedValue([]);
		provisioner.provision.mockResolvedValue({
			inserted: [],
			redefined: [],
			unchanged: [],
			removed: [],
		});
		provisioner.deprovisionOwnerMember.mockResolvedValue({ removed: 0 });
		provisioner.deprovisionOwnerTaskType.mockResolvedValue({ removed: 0 });
	});

	describe('one-time schedules', () => {
		beforeEach(() => {
			vi.useFakeTimers();
			vi.setSystemTime('2026-08-04T09:00:00.000Z');
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('schedules a future instant once and includes its identity in the payload', async () => {
			const runAt = '2026-08-04T09:00:01.000Z';
			taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([
				snapshot({ cronExpression: null, runAt: new Date(runAt) }),
			]);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision).toHaveBeenCalledWith({
				owner: owner('task-1'),
				taskType: AGENT_TASK_TASK_TYPE,
				payload: { agentId: AGENT_ID, taskId: 'task-1', runAt },
				misfirePolicy: ScheduledJobMisfirePolicy.Skip,
				desired: [
					{
						name: `agent-task:${AGENT_ID}:task-1`,
						schedule: { kind: 'one_off', fireAt: new Date(runAt) },
						firstRunAt: new Date(runAt),
					},
				],
			});
		});

		it('preserves an already-provisioned one-time job within the misfire grace window', async () => {
			const runAt = new Date('2026-08-04T08:59:30.000Z');
			const nextRunAt = new Date('2026-08-04T08:59:30.000Z');
			taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([
				snapshot({ cronExpression: null, runAt }),
			]);
			scheduledJobRepository.findManyByOwner.mockResolvedValue([
				mock<ScheduledJob>({
					name: `agent-task:${AGENT_ID}:task-1`,
					kind: 'one_off',
					fireAt: runAt,
					nextRunAt,
				}),
			]);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision).toHaveBeenCalledWith({
				owner: owner('task-1'),
				taskType: AGENT_TASK_TASK_TYPE,
				payload: { agentId: AGENT_ID, taskId: 'task-1', runAt: runAt.toISOString() },
				misfirePolicy: ScheduledJobMisfirePolicy.Skip,
				desired: [
					{
						name: `agent-task:${AGENT_ID}:task-1`,
						schedule: { kind: 'one_off', fireAt: runAt },
						firstRunAt: nextRunAt,
					},
				],
			});
		});

		it.each([
			new Date('2026-08-04T08:59:59.000Z'),
			new Date('2026-08-04T09:00:00.000Z'),
			new Date('invalid'),
		])('removes a job at startup if its instant is not in the future: %s', async (runAt) => {
			taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([
				snapshot({ cronExpression: null, runAt }),
			]);

			await makeRegistrar().reconcileAll();

			expect(provisioner.provision.mock.calls[0][0]).toMatchObject({
				owner: owner('task-1'),
				desired: [],
			});
		});
	});

	describe('reconcile', () => {
		it('provisions each enabled snapshot as a skip-policy cron job owned by the agent through the task', async () => {
			taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([
				snapshot(),
				snapshot({ taskId: 'task-2', cronExpression: '30 8 * * 1', timezone: 'Europe/Berlin' }),
			]);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(taskSnapshotRepository.findEnabledByVersionId).toHaveBeenCalledWith('version-1');
			expect(provisioner.provision).toHaveBeenCalledTimes(2);
			expect(provisioner.provision).toHaveBeenNthCalledWith(1, {
				owner: owner('task-1'),
				taskType: AGENT_TASK_TASK_TYPE,
				payload: { agentId: AGENT_ID, taskId: 'task-1' },
				misfirePolicy: ScheduledJobMisfirePolicy.Skip,
				desired: [
					{
						name: `agent-task:${AGENT_ID}:task-1`,
						schedule: { kind: 'cron', cronExpression: '0 9 * * *', timezone: null },
						firstRunAt: expect.any(Date),
					},
				],
			});
			expect(provisioner.provision).toHaveBeenNthCalledWith(2, {
				owner: owner('task-2'),
				taskType: AGENT_TASK_TASK_TYPE,
				payload: { agentId: AGENT_ID, taskId: 'task-2' },
				misfirePolicy: ScheduledJobMisfirePolicy.Skip,
				desired: [
					{
						name: `agent-task:${AGENT_ID}:task-2`,
						schedule: { kind: 'cron', cronExpression: '30 8 * * 1', timezone: 'Europe/Berlin' },
						firstRunAt: expect.any(Date),
					},
				],
			});
		});

		it('removes the jobs of tasks that left the published config, keeping the ones still enabled', async () => {
			scheduledJobRepository.findOwnerMemberIds.mockResolvedValue(['task-1', 'task-gone']);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(scheduledJobRepository.findOwnerMemberIds).toHaveBeenCalledWith(
				OWNER_REF,
				AGENT_TASK_TASK_TYPE,
			);
			expect(provisioner.deprovisionOwnerMember).toHaveBeenCalledTimes(1);
			expect(provisioner.deprovisionOwnerMember).toHaveBeenCalledWith(owner('task-gone'));
		});

		it.each([
			[
				'the published version has no enabled task',
				() => taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([]),
			],
			[
				'the agent is deleted or unpublished',
				() => agentRepository.findActiveVersionId.mockResolvedValue(null),
			],
		])('removes every remaining agent-task job when %s', async (_, arrange) => {
			arrange();
			scheduledJobRepository.findOwnerMemberIds.mockResolvedValue(['task-1']);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision).not.toHaveBeenCalled();
			expect(provisioner.deprovisionOwnerMember).toHaveBeenCalledWith(owner('task-1'));
		});

		it('provisions no job for a snapshot with an invalid cron, warning instead of failing the reconcile', async () => {
			taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([
				snapshot({ taskId: 'bad-task', cronExpression: 'not a cron' }),
				snapshot(),
			]);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision).toHaveBeenCalledTimes(2);
			expect(provisioner.provision.mock.calls[0][0]).toMatchObject({
				owner: owner('bad-task'),
				desired: [],
			});
			expect(provisioner.provision.mock.calls[1][0].desired).toHaveLength(1);
			expect(logger.warn).toHaveBeenCalledWith(
				'Skipping task with invalid cron',
				expect.objectContaining({ taskId: 'bad-task' }),
			);
		});

		it('falls back to the instance timezone when a snapshot carries an unknown one', async () => {
			taskSnapshotRepository.findEnabledByVersionId.mockResolvedValue([
				snapshot({ timezone: 'Neverland/Nowhere' }),
			]);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision.mock.calls[0][0].desired[0].schedule).toEqual({
				kind: 'cron',
				cronExpression: '0 9 * * *',
				timezone: null,
			});
			expect(logger.warn).toHaveBeenCalledWith(
				'Task has unknown timezone, using instance timezone',
				expect.objectContaining({ timezone: 'Neverland/Nowhere' }),
			);
		});

		it('applies the version published while it ran, so the newest config wins', async () => {
			// version-1 has task-1, version-2 has task-2. The publish of version-2 lands
			// between the first read and the re-read.
			agentRepository.findActiveVersionId
				.mockResolvedValueOnce('version-1')
				.mockResolvedValueOnce('version-2')
				.mockResolvedValue('version-2');
			taskSnapshotRepository.findEnabledByVersionId.mockImplementation(async (versionId) =>
				versionId === 'version-1'
					? [snapshot()]
					: [snapshot({ versionId: 'version-2', taskId: 'task-2' })],
			);
			scheduledJobRepository.findOwnerMemberIds.mockResolvedValue(['task-1', 'task-2']);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision.mock.calls.at(-1)?.[0]).toMatchObject({
				owner: owner('task-2'),
			});
			expect(provisioner.deprovisionOwnerMember.mock.calls.at(-1)?.[0]).toEqual(owner('task-1'));
		});

		it('stops after a bounded number of passes when the active version never settles', async () => {
			let publishes = 0;
			agentRepository.findActiveVersionId.mockImplementation(async () => `version-${publishes++}`);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision).toHaveBeenCalledTimes(5);
			expect(logger.warn).toHaveBeenCalledWith(
				expect.stringContaining('Reconcile gave up'),
				expect.objectContaining({ agentId: AGENT_ID }),
			);
		});
	});

	describe('reconcileAll', () => {
		it('does nothing while the durable scheduler is off', async () => {
			await makeRegistrar({ enabled: false }).reconcileAll();

			expect(scheduledJobRepository.findOwnerIds).not.toHaveBeenCalled();
			expect(provisioner.provision).not.toHaveBeenCalled();
			expect(agentRepository.findPublishedAgentIds).not.toHaveBeenCalled();
		});

		it('deletes every agent’s jobs when the agent-tasks flag is off, so no occurrences pile up', async () => {
			scheduledJobRepository.findOwnerIds
				.mockResolvedValueOnce(['agent-a', 'agent-b'])
				.mockResolvedValueOnce([]);
			provisioner.deprovisionOwnerTaskType.mockResolvedValue({ removed: 2 });

			await makeRegistrar({ enabledForAgentTasks: false }).reconcileAll();

			expect(scheduledJobRepository.findOwnerIds).toHaveBeenNthCalledWith(
				1,
				'agent',
				expect.any(Date),
				500,
				undefined,
			);
			expect(scheduledJobRepository.findOwnerIds).toHaveBeenNthCalledWith(
				2,
				'agent',
				expect.any(Date),
				500,
				'agent-b',
			);
			expect(provisioner.deprovisionOwnerTaskType).toHaveBeenCalledWith(
				{ ownerType: 'agent', ownerId: 'agent-a' },
				AGENT_TASK_TASK_TYPE,
			);
			expect(provisioner.deprovisionOwnerTaskType).toHaveBeenCalledWith(
				{ ownerType: 'agent', ownerId: 'agent-b' },
				AGENT_TASK_TASK_TYPE,
			);
			expect(provisioner.provision).not.toHaveBeenCalled();
		});

		it('reconciles every published agent, continuing past one that fails', async () => {
			agentRepository.findPublishedAgentIds.mockResolvedValue(['agent-broken', AGENT_ID]);
			const registrar = makeRegistrar();
			const reconcile = vi
				.spyOn(registrar, 'reconcile')
				.mockRejectedValueOnce(new Error('boom'))
				.mockResolvedValueOnce(undefined);

			await registrar.reconcileAll();

			expect(reconcile).toHaveBeenCalledTimes(2);
			expect(reconcile).toHaveBeenNthCalledWith(2, AGENT_ID);
			expect(logger.error).toHaveBeenCalledWith(
				'Failed to reconcile an agent’s durable jobs',
				expect.objectContaining({ agentId: 'agent-broken', error: 'boom' }),
			);
		});
	});
});
