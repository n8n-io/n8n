import { SettingsRepository, type OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

const SETTINGS_KEY = 'features.executionLimits';

/**
 * Holds the lock of the `features.executionLimits` settings row. Every execution limit write
 * takes this lock, so two writes run one after the other. The instance limit is stored in the
 * instance policy, not in this row.
 */
@Service()
export class ExecutionLimitSettingsStore {
	constructor(private readonly settingsRepository: SettingsRepository) {}

	/**
	 * Holds a write lock until the transaction of `ctx` ends, so a read-merge-write cannot lose
	 * a parallel change. A lock needs a row, so this creates an empty row when none exists.
	 */
	async lock(ctx: OperationContext): Promise<void> {
		await this.settingsRepository.getOrCreateWithWriteLock(SETTINGS_KEY, '{}', false, ctx);
	}
}
