import { Container } from '@n8n/di';
import { DataSource, type QueryRunner } from '@n8n/typeorm';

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
