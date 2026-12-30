import type { DataSource, MigrationInterface, QueryRunner } from '@n8n/typeorm';

/** Runs a migration in a transaction, as `runMigrations` does. */
export async function migrate(
	queryRunner: QueryRunner,
	migration: MigrationInterface,
	direction: 'up' | 'down',
): Promise<void> {
	await queryRunner.startTransaction();
	try {
		await migration[direction](queryRunner);
		await queryRunner.commitTransaction();
	} catch (error) {
		await queryRunner.rollbackTransaction();
		throw error;
	}
}

export async function waitUntilBlockedOnLock(dataSource: DataSource, pid: number): Promise<void> {
	for (let attempt = 0; attempt < 500; attempt++) {
		const [{ blocked }] = await dataSource.query<Array<{ blocked: number }>>(
			`SELECT count(*)::int AS blocked FROM pg_stat_activity
			 WHERE pid = $1 AND wait_event_type = 'Lock'`,
			[pid],
		);
		if (blocked > 0) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	throw new Error(`The backend ${pid} did not block on a lock`);
}
