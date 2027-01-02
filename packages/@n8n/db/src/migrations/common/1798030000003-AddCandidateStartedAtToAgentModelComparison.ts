import type { MigrationContext, ReversibleMigration } from '../migration-types';

/**
 * A comparison keeps the time that the first run of each candidate started. A replay replaces the runs
 * of the candidates, so the runs cannot give this time after a replay. The decisions of the Quality
 * panel use it to find the comparison that a publish came from. Existing comparisons get the first
 * start of each candidate from their current runs: these are the nearest known values. A comparison
 * with no started run of a candidate keeps NULL. Raw `ALTER TABLE` keeps SQLite from rebuilding
 * `agent_model_comparison`, which has child tables.
 */
export class AddCandidateStartedAtToAgentModelComparison1798030000003
	implements ReversibleMigration
{
	async up(context: MigrationContext) {
		const { escape, runQuery, isPostgres } = context;
		const tableName = escape.tableName('agent_model_comparison');
		const candidateStartedAt = escape.columnName('candidateStartedAt');

		// The same type as the other JSON columns of the table: JSON on Postgres, TEXT on SQLite.
		await runQuery(
			`ALTER TABLE ${tableName} ADD COLUMN ${candidateStartedAt} ${isPostgres ? 'JSON' : 'TEXT'}`,
		);
		if (isPostgres) {
			await runQuery(
				`COMMENT ON COLUMN ${tableName}.${candidateStartedAt} IS 'For each candidate model key, the ISO time that its first run started. A replay does not change it'`,
			);
		}
		await this.backfillFromRuns(context);
	}

	async down({ escape, runQuery }: MigrationContext) {
		// The first starts that the runs of a replay replaced are lost.
		await runQuery(
			`ALTER TABLE ${escape.tableName('agent_model_comparison')} DROP COLUMN ${escape.columnName('candidateStartedAt')}`,
		);
	}

	/** Sets the first start of each candidate from the started runs that are not baseline runs. */
	private async backfillFromRuns({ escape, runQuery, isPostgres }: MigrationContext) {
		const tableName = escape.tableName('agent_model_comparison');
		const runTable = escape.tableName('agent_model_comparison_run');
		const id = escape.columnName('id');
		const candidateStartedAt = escape.columnName('candidateStartedAt');
		const comparisonId = escape.columnName('comparisonId');
		const modelKey = escape.columnName('modelKey');
		const startedAt = escape.columnName('startedAt');
		const isBaseline = escape.columnName('isBaseline');

		// The same ISO format as `Date.prototype.toISOString`, in UTC.
		const isoTime = isPostgres
			? `to_char(firsts.${startedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
			: `strftime('%Y-%m-%dT%H:%M:%fZ', firsts.${startedAt})`;
		const objectOf = isPostgres ? 'json_object_agg' : 'json_group_object';

		await runQuery(
			`UPDATE ${tableName} SET ${candidateStartedAt} = starts.value FROM (` +
				`SELECT firsts.${comparisonId}, ${objectOf}(firsts.${modelKey}, ${isoTime}) AS value FROM (` +
				`SELECT ${comparisonId}, ${modelKey}, MIN(${startedAt}) AS ${startedAt} FROM ${runTable} ` +
				`WHERE ${isBaseline} = :isBaseline AND ${startedAt} IS NOT NULL ` +
				`GROUP BY ${comparisonId}, ${modelKey}` +
				`) firsts GROUP BY firsts.${comparisonId}` +
				`) starts WHERE ${tableName}.${id} = starts.${comparisonId}`,
			{ isBaseline: false },
		);
	}
}
