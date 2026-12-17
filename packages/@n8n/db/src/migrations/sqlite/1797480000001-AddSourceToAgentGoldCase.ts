import { AddSourceToAgentGoldCase1797480000001 as BaseMigration } from '../common/1797480000001-AddSourceToAgentGoldCase';

/**
 * Adding a column recreates `agent_gold_case` on SQLite. Two child tables have CASCADE FKs to it:
 * the recordings and the comparison runs. Disable FKs for the migration's duration.
 */
export class AddSourceToAgentGoldCase1797480000001 extends BaseMigration {
	withFKsDisabled = true as const;
}
