import type { Logger } from '@n8n/backend-common';
import type { GlobalConfig } from '@n8n/config';
import { ScheduledJobMisfirePolicy } from '@n8n/constants';
import type { ScheduledJob, ScheduledJobRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { AgentQualityCheckScheduledJobOwner } from '@/scheduling/agent-quality-check-scheduled-job-owner';
import type { DurableJobProvisioner } from '@/scheduling/durable-job-provisioner';

import type {
	QualityCheckScheduleRepository,
	QualityCheckScheduleRow,
} from '../../repositories/quality-check-schedule.repository';
import { QUALITY_CHECK_TASK_TYPE, qualityCheckCron } from '../quality-check-job';
import { QualityCheckJobRegistrar } from '../quality-check-job-registrar';

const AGENT_ID = 'agent-1';
const OWNER = { ownerType: 'agent-quality-check', ownerId: AGENT_ID, ownerMemberId: 'check' };

describe('QualityCheckJobRegistrar', () => {
	const logger = mock<Logger>();
	const schedules = mock<QualityCheckScheduleRepository>();
	const scheduledJobRepository = mock<ScheduledJobRepository>();
	const provisioner = mock<DurableJobProvisioner>();
	// The real owner, because the assertions below are about the owner shape that it produces.
	const owner = new AgentQualityCheckScheduledJobOwner(mock());

	const makeRegistrar = (enabled = true) =>
		new QualityCheckJobRegistrar(
			logger,
			mock<GlobalConfig>({
				scheduler: { enabled, ownerReconciliationBatchSize: 500 },
				generic: { timezone: 'UTC' },
			}),
			schedules,
			scheduledJobRepository,
			provisioner,
			owner,
		);

	const row = (overrides: Partial<QualityCheckScheduleRow> = {}) =>
		({ agentId: AGENT_ID, cadence: 'weekly', ...overrides }) as QualityCheckScheduleRow;

	beforeEach(() => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		schedules.find.mockResolvedValue(row());
		schedules.listActive.mockResolvedValue([row()]);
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

	describe('reconcile', () => {
		it('provisions one job on the cron of the agent, which skips missed checks', async () => {
			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision).toHaveBeenCalledWith({
				owner: OWNER,
				taskType: QUALITY_CHECK_TASK_TYPE,
				payload: { agentId: AGENT_ID },
				desired: [
					{
						name: `agent-quality-check:${AGENT_ID}`,
						schedule: {
							kind: 'cron',
							cronExpression: qualityCheckCron('weekly', AGENT_ID),
							timezone: 'UTC',
						},
						firstRunAt: expect.any(Date),
					},
				],
				misfirePolicy: ScheduledJobMisfirePolicy.Coalesce,
			});
		});

		it('uses the monthly cron for a monthly schedule', async () => {
			schedules.find.mockResolvedValue(row({ cadence: 'monthly' }));

			await makeRegistrar().reconcile(AGENT_ID);

			const [request] = provisioner.provision.mock.calls[0];
			expect(request.desired[0].schedule).toMatchObject({
				cronExpression: qualityCheckCron('monthly', AGENT_ID),
			});
		});

		it('removes the job of a disabled schedule', async () => {
			schedules.find.mockResolvedValue(row({ cadence: 'disabled' }));

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.provision).not.toHaveBeenCalled();
			expect(provisioner.deprovisionOwnerMember).toHaveBeenCalledWith(OWNER);
		});

		it('removes the job when the agent has no schedule', async () => {
			schedules.find.mockResolvedValue(null);

			await makeRegistrar().reconcile(AGENT_ID);

			expect(provisioner.deprovisionOwnerMember).toHaveBeenCalledWith(OWNER);
		});
	});

	describe('reconcileAll', () => {
		it('provisions the job of every active schedule', async () => {
			schedules.listActive.mockResolvedValue([row(), row({ agentId: 'agent-2' })]);

			await makeRegistrar().reconcileAll();

			expect(provisioner.provision).toHaveBeenCalledTimes(2);
		});

		it('goes on with the other agents when one fails', async () => {
			schedules.listActive.mockResolvedValue([row(), row({ agentId: 'agent-2' })]);
			schedules.find.mockRejectedValueOnce(new Error('db down'));

			await makeRegistrar().reconcileAll();

			expect(provisioner.provision).toHaveBeenCalledTimes(1);
			expect(logger.error).toHaveBeenCalled();
		});

		it('removes every check job when the scheduler is off', async () => {
			scheduledJobRepository.findOwnerIds
				.mockResolvedValueOnce([AGENT_ID])
				.mockResolvedValueOnce([]);

			await makeRegistrar(false).reconcileAll();

			expect(schedules.listActive).not.toHaveBeenCalled();
			expect(provisioner.deprovisionOwnerTaskType).toHaveBeenCalledWith(
				{ ownerType: 'agent-quality-check', ownerId: AGENT_ID },
				QUALITY_CHECK_TASK_TYPE,
			);
		});
	});

	describe('nextRunAt', () => {
		it('reads the next run of the job of the agent', async () => {
			const next = new Date('2026-12-21T09:00:00.000Z');
			scheduledJobRepository.findManyByOwner.mockResolvedValue([
				{ nextRunAt: next } as ScheduledJob,
			]);

			expect(await makeRegistrar().nextRunAt(AGENT_ID)).toEqual(next);
			expect(scheduledJobRepository.findManyByOwner).toHaveBeenCalledWith(
				scheduledJobRepository.manager,
				OWNER,
			);
		});

		it('is null when the agent has no job', async () => {
			expect(await makeRegistrar().nextRunAt(AGENT_ID)).toBeNull();
		});

		it('is null when the scheduler is off', async () => {
			expect(await makeRegistrar(false).nextRunAt(AGENT_ID)).toBeNull();
			expect(scheduledJobRepository.findManyByOwner).not.toHaveBeenCalled();
		});
	});
});
