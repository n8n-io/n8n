import type { Logger } from '@n8n/backend-common';
import { UnexpectedError } from '@n8n/errors';
import type { ClaimedTask, DispatchReporter } from '@n8n/scheduler';
import { mock } from 'vitest-mock-extended';

import { AgentWakeupTimerTaskHandler } from '../agent-wakeup-timer-task-handler';
import type { AgentWakeupTimerService } from '../agent-wakeup-timer.service';

describe('AgentWakeupTimerTaskHandler', () => {
	let logger: ReturnType<typeof mock<Logger>>;
	let wakeupTimerService: ReturnType<typeof mock<AgentWakeupTimerService>>;
	let report: ReturnType<typeof mock<DispatchReporter>>;
	let handler: AgentWakeupTimerTaskHandler;

	const makeTask = (payload: Record<string, unknown>): ClaimedTask =>
		({
			id: 1,
			jobId: 10,
			payload,
		}) as unknown as ClaimedTask;

	beforeEach(() => {
		logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		wakeupTimerService = mock<AgentWakeupTimerService>();
		report = mock<DispatchReporter>();
		const dispatchedReceipt = mock<ReturnType<DispatchReporter['dispatched']>>();
		const notDispatchedReceipt = mock<ReturnType<DispatchReporter['notDispatched']>>();
		report.dispatched.mockReturnValue(dispatchedReceipt);
		report.notDispatched.mockReturnValue(notDispatchedReceipt);

		handler = new AgentWakeupTimerTaskHandler(logger, wakeupTimerService);
	});

	it('throws UnexpectedError when payload is missing required fields', async () => {
		await expect(handler.execute(makeTask({ timerId: 't1' }), report)).rejects.toThrow(
			UnexpectedError,
		);
	});

	it('reports dispatched when the wakeup timer fires cleanly', async () => {
		wakeupTimerService.handleScheduledFire.mockResolvedValue('dispatched');

		const result = await handler.execute(
			makeTask({ timerId: 'timer-1', threadId: 'thread-1', agentId: 'agent-1' }),
			report,
		);

		expect(wakeupTimerService.handleScheduledFire).toHaveBeenCalledWith('timer-1');
		expect(report.dispatched).toHaveBeenCalledTimes(1);
		expect(result).toBe(report.dispatched.mock.results[0].value);
	});

	it.each(['stale', 'duplicate'] as const)(
		'reports notDispatched when outcome is %s',
		async (outcome) => {
			wakeupTimerService.handleScheduledFire.mockResolvedValue(outcome);

			const result = await handler.execute(
				makeTask({ timerId: 'timer-1', threadId: 'thread-1', agentId: 'agent-1' }),
				report,
			);

			expect(report.notDispatched).toHaveBeenCalledTimes(1);
			expect(result).toBe(report.notDispatched.mock.results[0].value);
		},
	);
});
