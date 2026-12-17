import { CreateAgentQualityCheckSchedule1797515062926 as BaseMigration } from '../common/1797515062926-CreateAgentQualityCheckSchedule';

/**
 * SQLite recreates `agent_model_comparison` when columns are added or dropped. The CASCADE foreign keys
 * of its runs and recordings would delete those rows during the recreate, so the foreign keys are off
 * for this migration.
 */
export class CreateAgentQualityCheckSchedule1797515062926 extends BaseMigration {
	withFKsDisabled = true as const;
}
