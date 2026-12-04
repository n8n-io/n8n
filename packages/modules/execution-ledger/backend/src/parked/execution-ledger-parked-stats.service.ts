import { FoldStepRegistry, UNREADABLE_ROWS_STEP } from '@n8n/db';
import { Service } from '@n8n/di';

import { ExecutionLedgerParkedRepository } from '../database/repositories/execution-ledger-parked.repository';

/**
 * Reads parked execution ledger counts for monitoring.
 * Includes 0 for every registered fold step and `_unreadable` so alerts do not need `absent()`.
 */
@Service()
export class ExecutionLedgerParkedStatsService {
	constructor(
		private readonly parkedRepository: ExecutionLedgerParkedRepository,
		private readonly stepRegistry: FoldStepRegistry,
	) {}

	async getParkedRowCounts(): Promise<Record<string, number>> {
		const dbCounts = await this.parkedRepository.countRowsByStep({});
		const counts: Record<string, number> = { [UNREADABLE_ROWS_STEP]: 0 };

		for (const step of this.stepRegistry.getAll()) {
			counts[step.name] = 0;
		}
		for (const [step, rows] of Object.entries(dbCounts)) {
			counts[step] = rows;
		}

		return counts;
	}
}
