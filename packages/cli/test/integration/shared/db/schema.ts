import { Container } from '@n8n/di';
import { DataSource, type MigrationInterface, type QueryRunner } from '@n8n/typeorm';

async function checkSchema(check: (runner: QueryRunner) => Promise<boolean>) {
	const runner = Container.get(DataSource).createQueryRunner();
	try {
		return await check(runner);
	} finally {
		await runner.release();
	}
}

export async function hasColumn(table: string, column: string) {
	return await checkSchema(async (runner) => await runner.hasColumn(table, column));
}

export async function hasTable(table: string) {
	return await checkSchema(async (runner) => await runner.hasTable(table));
}

export async function runMigration(migration: MigrationInterface, direction: 'up' | 'down') {
	// Table rebuilds can leave stale schema metadata on a reused query runner.
	const runner = Container.get(DataSource).createQueryRunner();
	let beforeMigrationCalled = false;
	let transactionStarted = false;
	try {
		if (direction === 'up' || migration.withFKsDisabled === true) {
			await runner.beforeMigration();
			beforeMigrationCalled = true;
		}
		await runner.startTransaction();
		transactionStarted = true;
		await migration[direction](runner);
		await runner.commitTransaction();
		transactionStarted = false;
		if (beforeMigrationCalled) {
			await runner.afterMigration();
			beforeMigrationCalled = false;
		}
	} catch (error) {
		if (transactionStarted && runner.isTransactionActive) {
			try {
				await runner.rollbackTransaction();
			} catch {}
		}
		if (beforeMigrationCalled) {
			try {
				await runner.afterMigration();
			} catch {}
		}
		throw error;
	} finally {
		await runner.release();
	}
}
