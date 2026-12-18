import type { MigrationContext, ReversibleMigration } from '../migration-types';

const periodTable = 'insights_by_period';

/**
 * The Insights fold updates the hourly rows of the current period in place
 * every few seconds, next to a large history. A small fillfactor keeps the
 * value updates HOT, and a flat autovacuum threshold reclaims dead row
 * versions promptly at any table size.
 */
export class TuneInsightsByPeriodAutovacuum1797605325282 implements ReversibleMigration {
	async up({ escape, isPostgres, runQuery }: MigrationContext) {
		if (!isPostgres) return;

		await runQuery(
			`ALTER TABLE ${escape.tableName(periodTable)} SET (fillfactor = 90, autovacuum_vacuum_scale_factor = 0.0, autovacuum_vacuum_threshold = 1000)`,
		);
	}

	async down({ escape, isPostgres, runQuery }: MigrationContext) {
		if (!isPostgres) return;

		await runQuery(
			`ALTER TABLE ${escape.tableName(periodTable)} RESET (fillfactor, autovacuum_vacuum_scale_factor, autovacuum_vacuum_threshold)`,
		);
	}
}
