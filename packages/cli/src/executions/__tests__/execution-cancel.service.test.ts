import type { ExecutionLedger } from '@n8n/backend-services';
import type { CanceledExecution, ExecutionRepository } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { ExecutionCancelService } from '@/executions/execution-cancel.service';

describe('ExecutionCancelService', () => {
	const executionRepository = mock<ExecutionRepository>();
	const executionLedger = mock<ExecutionLedger>({ isEnabled: true });
	let cancelService: ExecutionCancelService;

	const startedAt = new Date('2025-01-01T00:00:00.000Z');
	const stoppedAt = new Date('2025-01-01T00:01:00.000Z');
	const canceledExecution = (id: string): CanceledExecution => ({
		id,
		workflowId: `workflow-${id}`,
		workflowName: `Workflow ${id}`,
		mode: 'trigger',
		startedAt,
		stoppedAt,
	});

	beforeEach(() => {
		vi.resetAllMocks();
		Object.defineProperty(executionLedger, 'isEnabled', { value: true, configurable: true });
		executionLedger.recordEndedInTransaction.mockResolvedValue();
		cancelService = new ExecutionCancelService(executionRepository, executionLedger);
	});

	it('records one canceled row for each run the cancel moved', async () => {
		const rows = [canceledExecution('1'), canceledExecution('2')];
		executionRepository.markAsCanceled.mockResolvedValue(rows);

		const { canceled } = await cancelService.markAsCanceled(['1', '2', '3'], ['running']);

		expect(executionRepository.markAsCanceled).toHaveBeenCalledWith(
			['1', '2', '3'],
			['running'],
			expect.any(Function),
		);
		expect(canceled.map(({ id }) => id)).toEqual(['1', '2']);
	});

	it('hands the moved rows and the transaction to the ledger', async () => {
		const rows = [canceledExecution('1'), canceledExecution('2')];
		const txCtx = { trx: mock() } as never;
		executionRepository.markAsCanceled.mockImplementation(async (_ids, _from, callback) => {
			await callback?.(rows, txCtx);
			return rows;
		});

		await cancelService.markAsCanceled(['1', '2']);

		expect(executionLedger.recordEndedInTransaction).toHaveBeenCalledWith(
			expect.objectContaining({ executionId: '1', outcome: 'canceled', runtimeMs: 60_000 }),
			txCtx,
		);
		expect(executionLedger.recordEndedInTransaction).toHaveBeenCalledWith(
			expect.objectContaining({ executionId: '2', outcome: 'canceled', runtimeMs: 60_000 }),
			txCtx,
		);
	});

	it('passes no callback when the ledger is off', async () => {
		Object.defineProperty(executionLedger, 'isEnabled', { value: false, configurable: true });
		executionRepository.markAsCanceled.mockResolvedValue([]);

		await cancelService.markAsCanceled(['1']);

		expect(executionRepository.markAsCanceled).toHaveBeenCalledWith(['1'], undefined, undefined);
	});
});
