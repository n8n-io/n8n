import type { Logger } from '@n8n/backend-common';
import { createDispatchReporter, type ClaimedTask } from '@n8n/scheduler';
import { mock } from 'vitest-mock-extended';

import type { AgentTaskService } from '../../agent-task.service';
import { AGENT_TASK_TASK_TYPE } from '../agent-task-job';
import type { AgentTaskJobRegistrar } from '../agent-task-job-registrar';
import { AgentTaskTaskHandler } from '../agent-task-task-handler';

const AGENT_ID = 'agent-1';
const TASK_ID = 'task-1';

describe('AgentTaskTaskHandler', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const agentTaskService = mock<AgentTaskService>();
	const registrar = mock<AgentTaskJobRegistrar>();

	const handler = new AgentTaskTaskHandler(logger, agentTaskService, registrar);

	// The dispatch-marker callback of the executor. vi.clearAllMocks() clears it in each test.
	const onDispatch = vi.fn();
	const report = createDispatchReporter(onDispatch);

	const scheduledFor = new Date('2026-08-04T09:00:00.000Z');

	const buildTask = (overrides: Partial<ClaimedTask> = {}): ClaimedTask => ({
		id: 'occurrence-1',
		jobId: 7,
		taskType: AGENT_TASK_TASK_TYPE,
		payload: { agentId: AGENT_ID, taskId: TASK_ID },
		scheduledFor,
		runAt: scheduledFor,
		status: 'running',
		attempts: 0,
		maxAttempts: 1,
		timeoutSeconds: 300,
		leaseEpoch: 1,
		...overrides,
	});

	const flushAsyncWork = async () => await new Promise(setImmediate);

	beforeEach(() => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		agentTaskService.startScheduledRun.mockResolvedValue('started');
		registrar.reconcile.mockResolvedValue(undefined);
	});

	it.each([
		['an invalid runAt', { agentId: AGENT_ID, taskId: TASK_ID, runAt: 'invalid' }],
		['a missing taskId', { agentId: AGENT_ID }],
		['an empty agentId', { agentId: '', taskId: TASK_ID }],
	])('throws on a payload with %s without reporting a dispatch', async (_, payload) => {
		const task = buildTask({ payload });

		await expect(handler.execute(task, report)).rejects.toThrow('Invalid agent-task payload');
		expect(onDispatch).not.toHaveBeenCalled();
		expect(agentTaskService.startScheduledRun).not.toHaveBeenCalled();
	});

	describe('one-time occurrences', () => {
		const runAt = '2026-08-04T09:00:00.000Z';
		const task = buildTask({ payload: { agentId: AGENT_ID, taskId: TASK_ID, runAt } });

		beforeEach(() => {
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('passes the scheduled instant to the run even if dispatch is slightly late', async () => {
			vi.setSystemTime('2026-08-04T08:59:59.000Z');
			const main = new AgentTaskTaskHandler(logger, agentTaskService, registrar);
			vi.setSystemTime('2026-08-04T09:00:01.000Z');

			const decision = await main.execute(task, report);

			expect(agentTaskService.startScheduledRun).toHaveBeenCalledWith(AGENT_ID, TASK_ID, runAt);
			expect(decision).toBe(report.dispatched());
		});

		it('drops a missed occurrence claimed before startup reconciliation completes', async () => {
			vi.setSystemTime('2026-08-04T09:00:01.000Z');
			const main = new AgentTaskTaskHandler(logger, agentTaskService, registrar);

			const decision = await main.execute(task, report);

			expect(agentTaskService.startScheduledRun).not.toHaveBeenCalled();
			expect(decision).toBe(report.notDispatched());
		});
	});

	describe('stale occurrences', () => {
		beforeEach(() => {
			agentTaskService.startScheduledRun.mockResolvedValue('stale');
		});

		it('completes without effect and self-heals', async () => {
			const decision = await handler.execute(buildTask(), report);
			await flushAsyncWork();

			expect(decision).toBe(report.notDispatched());
			expect(onDispatch).not.toHaveBeenCalled();
			expect(registrar.reconcile).toHaveBeenCalledWith(AGENT_ID);
		});

		it('completes the occurrence and logs when the self-heal reconcile fails', async () => {
			registrar.reconcile.mockRejectedValue(new Error('db down'));

			const decision = await handler.execute(buildTask(), report);
			await flushAsyncWork();

			expect(decision).toBe(report.notDispatched());
			expect(onDispatch).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to reconcile an agent after a stale occurrence',
				expect.objectContaining({ agentId: AGENT_ID, error: 'db down' }),
			);
		});
	});

	it.each(['skipped-active', 'skipped-disabled'] as const)(
		'completes a %s tick without dispatching or removing the schedule',
		async (outcome) => {
			agentTaskService.startScheduledRun.mockResolvedValue(outcome);

			const decision = await handler.execute(buildTask(), report);

			expect(decision).toBe(report.notDispatched());
			expect(onDispatch).not.toHaveBeenCalled();
			expect(registrar.reconcile).not.toHaveBeenCalled();
			expect(logger.warn).not.toHaveBeenCalled();
		},
	);

	it('reports dispatched after handing the run off', async () => {
		const decision = await handler.execute(buildTask(), report);

		expect(agentTaskService.startScheduledRun).toHaveBeenCalledWith(AGENT_ID, TASK_ID);
		expect(onDispatch).toHaveBeenCalledTimes(1);
		expect(decision).toBe(report.dispatched());
	});
});
