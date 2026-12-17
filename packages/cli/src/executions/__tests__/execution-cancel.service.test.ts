import { Logger } from '@n8n/backend-common';
import type { ExecutionLedger } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import type { CanceledExecution, ExecutionRepository, Project } from '@n8n/db';
import { EntityNotFoundError } from '@n8n/typeorm';
import { mock } from 'vitest-mock-extended';

import { ExecutionCancelService } from '@/executions/execution-cancel.service';
import { OwnershipService } from '@/services/ownership.service';

describe('ExecutionCancelService', () => {
	const executionRepository = mock<ExecutionRepository>();
	const executionLedger = mock<ExecutionLedger>({ isEnabled: true });
	const logger = mockInstance(Logger);
	const ownershipService = mockInstance(OwnershipService);
	let cancelService: ExecutionCancelService;

	const startedAt = new Date('2025-01-01T00:00:00.000Z');
	const stoppedAt = new Date('2025-01-01T00:01:00.000Z');
	const canceledExecution = (
		id: string,
		overrides: Partial<CanceledExecution> = {},
	): CanceledExecution => ({
		id,
		workflowId: `workflow-${id}`,
		workflowName: `Workflow ${id}`,
		mode: 'trigger',
		startedAt,
		stoppedAt,
		...overrides,
	});

	beforeEach(() => {
		vi.resetAllMocks();
		Object.defineProperty(executionLedger, 'isEnabled', { value: true, configurable: true });
		executionLedger.recordEndedBatchInTransaction.mockResolvedValue();
		cancelService = new ExecutionCancelService(executionRepository, executionLedger);
	});

	describe('endedFacts', () => {
		it('returns undefined when the ledger is off', async () => {
			Object.defineProperty(executionLedger, 'isEnabled', { value: false, configurable: true });

			const facts = await cancelService.endedFacts(canceledExecution('1'));

			expect(facts).toBeUndefined();
			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
		});

		it('uses the project id already attached to the execution without looking up ownership', async () => {
			const facts = await cancelService.endedFacts(
				canceledExecution('1', { project: { id: 'project-1', customTelemetryTags: [] } }),
			);

			expect(facts).toEqual({
				executionId: '1',
				workflowId: 'workflow-1',
				workflowName: 'Workflow 1',
				mode: 'trigger',
				projectId: 'project-1',
				occurredAt: stoppedAt,
				outcome: 'canceled',
				runtimeMs: 60_000,
				timeSavedMin: 0,
			});
			expect(ownershipService.getWorkflowProjectCached).not.toHaveBeenCalled();
		});

		it('falls back to OwnershipService when the execution has no project attached', async () => {
			ownershipService.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: 'proj-2' }));

			const facts = await cancelService.endedFacts(canceledExecution('1'));

			expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledExactlyOnceWith(
				'workflow-1',
			);
			expect(facts).toMatchObject({ executionId: '1', projectId: 'proj-2', outcome: 'canceled' });
		});

		it('returns facts with no project and logs no warning when the workflow has no owner project', async () => {
			ownershipService.getWorkflowProjectCached.mockRejectedValue(
				new EntityNotFoundError('SharedWorkflow', { workflowId: 'workflow-1' }),
			);

			const facts = await cancelService.endedFacts(canceledExecution('1'));

			expect(facts).toMatchObject({
				executionId: '1',
				projectId: undefined,
				outcome: 'canceled',
			});
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it('logs a warning and still returns facts when reading the owner project fails unexpectedly', async () => {
			const dbError = new Error('cache read failed');
			ownershipService.getWorkflowProjectCached.mockRejectedValue(dbError);

			const facts = await cancelService.endedFacts(canceledExecution('1'));

			expect(facts).toMatchObject({
				executionId: '1',
				projectId: undefined,
				outcome: 'canceled',
			});
			expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
				'Failed to read the owner project for an ended ledger row',
				{ workflowId: 'workflow-1', error: dbError },
			);
		});
	});

	describe('markAsCanceled', () => {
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

		it('hands the moved rows as one batch and the transaction to the ledger', async () => {
			const rows = [canceledExecution('1'), canceledExecution('2')];
			const txCtx = { trx: mock() } as never;
			executionRepository.markAsCanceled.mockImplementation(async (_ids, _from, inTransaction) => {
				await inTransaction?.(rows, txCtx);
				return rows;
			});

			await cancelService.markAsCanceled(['1', '2']);

			expect(executionLedger.recordEndedBatchInTransaction).toHaveBeenCalledExactlyOnceWith(
				[
					expect.objectContaining({ executionId: '1', outcome: 'canceled', runtimeMs: 60_000 }),
					expect.objectContaining({ executionId: '2', outcome: 'canceled', runtimeMs: 60_000 }),
				],
				txCtx,
			);
		});

		it('skips the ledger batch call when no rows were canceled', async () => {
			const txCtx = { trx: mock() } as never;
			executionRepository.markAsCanceled.mockImplementation(async (_ids, _from, inTransaction) => {
				await inTransaction?.([], txCtx);
				return [];
			});

			await cancelService.markAsCanceled(['1']);

			expect(executionLedger.recordEndedBatchInTransaction).not.toHaveBeenCalled();
		});

		it('passes no callback when the ledger is off', async () => {
			Object.defineProperty(executionLedger, 'isEnabled', { value: false, configurable: true });
			executionRepository.markAsCanceled.mockResolvedValue([]);

			await cancelService.markAsCanceled(['1']);

			expect(executionRepository.markAsCanceled).toHaveBeenCalledWith(['1'], undefined, undefined);
		});
	});
});
