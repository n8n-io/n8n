import type { Logger } from '@n8n/backend-common';
import { mock } from 'vitest-mock-extended';
import type { InstanceSettings } from 'n8n-core';
import { ManualExecutionCancelledError } from 'n8n-workflow';

import type { ActiveExecutions } from '@/active-executions';
import type { IExecutingWorkflowData } from '@/interfaces';
import { ExecutionStopService } from '@/scaling/execution-stop.service';
import type { JobProcessor } from '@/scaling/job-processor';
import type { Publisher } from '@n8n/backend-services';

describe('ExecutionStopService', () => {
	const publisher = mock<Publisher>();
	const activeExecutions = mock<ActiveExecutions>();
	const jobProcessor = mock<JobProcessor>();

	const createService = (instanceType: InstanceSettings['instanceType']) => {
		const logger = mock<Logger>();
		logger.scoped.mockReturnValue(logger);
		return new ExecutionStopService(
			logger,
			mock<InstanceSettings>({ instanceType }),
			publisher,
			activeExecutions,
			jobProcessor,
		);
	};

	afterEach(() => vi.clearAllMocks());

	beforeEach(() => jobProcessor.stopJobByExecutionId.mockReturnValue(false));

	describe('requestStop', () => {
		it('should broadcast a stop-execution command from a main process', async () => {
			const service = createService('main');

			await service.requestStop('exec-1');

			expect(publisher.publishCommand).toHaveBeenCalledWith({
				command: 'stop-execution',
				payload: { executionId: 'exec-1' },
			});
		});

		it('should not broadcast from a worker process', async () => {
			const service = createService('worker');

			await service.requestStop('exec-1');

			expect(publisher.publishCommand).not.toHaveBeenCalled();
		});
	});

	describe('handleStopExecution', () => {
		it('should cancel the execution when this worker is running it', () => {
			const service = createService('worker');
			activeExecutions.has.mockReturnValue(true);

			service.handleStopExecution({ executionId: 'exec-1' });

			expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
				'exec-1',
				expect.any(ManualExecutionCancelledError),
			);
		});

		it('should stop the running top-level job when this worker runs it', () => {
			const service = createService('worker');
			jobProcessor.stopJobByExecutionId.mockReturnValue(true);

			service.handleStopExecution({ executionId: 'exec-1' });

			expect(jobProcessor.stopJobByExecutionId).toHaveBeenCalledWith('exec-1');
			expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
		});

		it('should do nothing when this worker is not running the execution', () => {
			const service = createService('worker');
			activeExecutions.has.mockReturnValue(false);

			service.handleStopExecution({ executionId: 'exec-1' });

			expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
		});
	});

	describe('handleStopExecutionOnMain', () => {
		it('should cancel a run that this main runs in process', () => {
			const service = createService('main');
			activeExecutions.has.mockReturnValue(true);
			activeExecutions.getExecutionOrFail.mockReturnValue(
				mock<IExecutingWorkflowData>({ isQueueJob: undefined }),
			);

			service.handleStopExecutionOnMain({ executionId: 'exec-1' });

			expect(activeExecutions.stopExecution).toHaveBeenCalledWith(
				'exec-1',
				expect.any(ManualExecutionCancelledError),
			);
		});

		it('should leave an enqueued run to its worker', () => {
			const service = createService('main');
			activeExecutions.has.mockReturnValue(true);
			activeExecutions.getExecutionOrFail.mockReturnValue(
				mock<IExecutingWorkflowData>({ isQueueJob: true }),
			);

			service.handleStopExecutionOnMain({ executionId: 'exec-1' });

			expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
		});

		it('should do nothing when this main is not running the execution', () => {
			const service = createService('main');
			activeExecutions.has.mockReturnValue(false);

			service.handleStopExecutionOnMain({ executionId: 'exec-1' });

			expect(activeExecutions.stopExecution).not.toHaveBeenCalled();
		});
	});
});
