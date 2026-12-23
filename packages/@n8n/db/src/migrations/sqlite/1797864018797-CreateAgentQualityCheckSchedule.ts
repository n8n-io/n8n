import { CreateAgentQualityCheckSchedule1797864018797 as BaseMigration } from '../common/1797864018797-CreateAgentQualityCheckSchedule';

/**
 * SQLite recreates `agent_model_comparison` when columns are added or dropped. The CASCADE foreign keys
 * of its runs and recordings would delete those rows during the recreate, so the foreign keys are off
 * for this migration.
 */
export class CreateAgentQualityCheckSchedule1797864018797 extends BaseMigration {
	withFKsDisabled = true as const;
}
