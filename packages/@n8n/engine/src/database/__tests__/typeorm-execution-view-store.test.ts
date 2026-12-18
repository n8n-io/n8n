import type { Repository } from '@n8n/typeorm';
import { describe, expect, it, vi } from 'vitest';

import type { WorkflowExecution, WorkflowStepExecution } from '../entities';
import { TypeOrmExecutionViewStore } from '../typeorm-execution-view-store';

describe('TypeOrmExecutionViewStore', () => {
	it('joins only the graph steps into the steps of the execution view', async () => {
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
			"step.execution_id = execution.id AND step.kind = 'graph'",
		);
	});
});
