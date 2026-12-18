import type { Repository } from '@n8n/typeorm';
import { describe, expect, it, vi } from 'vitest';

import type { WorkflowExecution, WorkflowStepExecution } from '../entities';
import { TypeOrmExecutionViewStore } from '../typeorm-execution-view-store';

function makeQueryBuilder(result: { getRawOne?: unknown; getRawMany?: unknown }) {
	return {
		select: vi.fn().mockReturnThis(),
		from: vi.fn().mockReturnThis(),
		where: vi.fn().mockReturnThis(),
		andWhere: vi.fn().mockReturnThis(),
		orderBy: vi.fn().mockReturnThis(),
		getRawOne: vi.fn().mockResolvedValue(result.getRawOne),
		getRawMany: vi.fn().mockResolvedValue(result.getRawMany),
	};
}

function makeStore(steps: object): TypeOrmExecutionViewStore {
	return new TypeOrmExecutionViewStore(
		{ metadata: { tableName: 'workflow_execution' } } as unknown as Repository<WorkflowExecution>,
		steps as unknown as Repository<WorkflowStepExecution>,
	);
}

describe('TypeOrmExecutionViewStore', () => {
	it('joins the graph steps and the spawned steps into the steps of the execution view', async () => {
		const view = { id: 'exec-1', steps: [] };
		const query = {
			select: vi.fn().mockReturnThis(),
			addSelect: vi.fn().mockReturnThis(),
			where: vi.fn().mockReturnThis(),
			leftJoin: vi.fn().mockReturnThis(),
			groupBy: vi.fn().mockReturnThis(),
			addGroupBy: vi.fn().mockReturnThis(),
			getRawOne: vi.fn().mockResolvedValue(view),
		};
		const executions = {
			createQueryBuilder: vi.fn().mockReturnValue(query),
			metadata: { tableName: 'workflow_execution' },
		};
		const steps = { metadata: { tableName: 'workflow_step_execution' } };
		const store = new TypeOrmExecutionViewStore(
			executions as unknown as Repository<WorkflowExecution>,
			steps as unknown as Repository<WorkflowStepExecution>,
		);

		expect(await store.loadExecutionWithStepsView('exec-1')).toBe(view);
		expect(query.leftJoin).toHaveBeenCalledWith(
			'workflow_step_execution',
			'step',
			'step.execution_id = execution.id',
		);
	});

	it('reads one step by its id and the id of its execution', async () => {
		const step = { id: 'step-a' };
		const query = makeQueryBuilder({ getRawOne: { step } });
		const store = makeStore({ createQueryBuilder: vi.fn().mockReturnValue(query) });

		expect(await store.loadStepView('exec-1', 'step-a')).toBe(step);
		expect(query.where).toHaveBeenCalledWith('step.id = :stepId', { stepId: 'step-a' });
		expect(query.andWhere).toHaveBeenCalledWith('step.execution_id = :executionId', {
			executionId: 'exec-1',
		});
	});

	it('reads no step when the execution has no step with that id', async () => {
		const query = makeQueryBuilder({ getRawOne: undefined });
		const store = makeStore({ createQueryBuilder: vi.fn().mockReturnValue(query) });

		expect(await store.loadStepView('exec-1', 'step-a')).toBeUndefined();
	});

	it.each([
		['with a round', { attempt: 2, round: 1 }, true],
		['without a round', { attempt: 2 }, false],
	])(
		'reads the journal entries of one step %s, in the order of the writes',
		async (_name, filter, byRound) => {
			const entry = { id: 'entry-1' };
			const query = makeQueryBuilder({ getRawMany: [{ entry }] });
			const store = makeStore({
				manager: { createQueryBuilder: vi.fn().mockReturnValue(query) },
			});

			expect(await store.loadStepJournal('exec-1', 'step-a', filter)).toEqual([entry]);
			expect(query.from).toHaveBeenCalledWith('workflow_step_journal', 'entry');
			expect(query.where).toHaveBeenCalledWith('entry.execution_id = :executionId', {
				executionId: 'exec-1',
			});
			expect(query.andWhere).toHaveBeenCalledWith('entry.step_id = :stepId', { stepId: 'step-a' });
			expect(query.andWhere).toHaveBeenCalledWith('entry.attempt = :attempt', { attempt: 2 });
			if (byRound) {
				expect(query.andWhere).toHaveBeenCalledWith('entry.round = :round', { round: 1 });
			} else {
				expect(query.andWhere).not.toHaveBeenCalledWith('entry.round = :round', expect.anything());
			}
			expect(query.orderBy).toHaveBeenCalledWith('entry.id', 'ASC');
		},
	);
});
