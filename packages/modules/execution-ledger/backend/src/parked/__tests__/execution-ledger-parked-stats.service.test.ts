import { FoldStepRegistry } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import type { ExecutionLedgerParkedRepository } from '../../database/repositories/execution-ledger-parked.repository';
import { ExecutionLedgerParkedStatsService } from '../execution-ledger-parked-stats.service';

describe('ExecutionLedgerParkedStatsService', () => {
	const parkedRepository = mock<ExecutionLedgerParkedRepository>();
	let stepRegistry: FoldStepRegistry;
	let service: ExecutionLedgerParkedStatsService;

	beforeEach(() => {
		vi.resetAllMocks();
		stepRegistry = new FoldStepRegistry();
		service = new ExecutionLedgerParkedStatsService(parkedRepository, stepRegistry);
	});

	it('fills 0 for registered steps and _unreadable, and keeps database counts over the defaults', async () => {
		stepRegistry.register({ name: 'workflow_statistics', fold: async () => undefined });
		stepRegistry.register({ name: 'execution_limit_usage', fold: async () => undefined });
		parkedRepository.countRowsByStep.mockResolvedValue({
			_unreadable: 7,
			workflow_statistics: 4,
			removed_step: 9,
		});

		await expect(service.getParkedRowCounts()).resolves.toEqual({
			_unreadable: 7,
			workflow_statistics: 4,
			execution_limit_usage: 0,
			removed_step: 9,
		});
	});
});
