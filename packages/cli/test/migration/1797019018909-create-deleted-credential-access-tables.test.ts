import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
	type TestMigrationContext,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { nanoid } from 'nanoid';

const MIGRATION_NAME = 'CreateDeletedCredentialAccessTables1797019018909';

describe('CreateDeletedCredentialAccessTables Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);

		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();

		await initDbUpToMigration(MIGRATION_NAME);
		await runSingleMigration(MIGRATION_NAME);
	});

	beforeEach(() => {
		context = createTestMigrationContext(dataSource);
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	async function insertProject() {
		const id = nanoid();
		await context.runQuery(
			`INSERT INTO ${table('project')} (id, name, type) VALUES (:id, :name, :type)`,
			{ id, name: 'Team', type: 'team' },
		);
		return id;
	}

	async function insertDeletedCredential(isGlobal?: boolean) {
		const credentialId = nanoid();
		const isGlobalColumn = isGlobal === undefined ? '' : `, ${column('isGlobal')}`;
		const isGlobalValue = isGlobal === undefined ? '' : ', :isGlobal';
		await context.runQuery(
			`INSERT INTO ${table('deleted_credential')} (${column('credentialId')}, ${column('deletedAt')}${isGlobalColumn}) VALUES (:credentialId, :deletedAt${isGlobalValue})`,
			{ credentialId, deletedAt: new Date(), isGlobal },
		);
		return credentialId;
	}

	async function insertSharing(credentialId: string, projectId: string) {
		await context.runQuery(
			`INSERT INTO ${table('deleted_credential_sharing')} (${column('credentialId')}, ${column('projectId')}, role) VALUES (:credentialId, :projectId, :role)`,
			{ credentialId, projectId, role: 'credential:owner' },
		);
	}

	async function countSharings(credentialId: string) {
		const [{ count }] = await context.runQuery<Array<{ count: number | string }>>(
			`SELECT COUNT(*) AS count FROM ${table('deleted_credential_sharing')} WHERE ${column('credentialId')} = :credentialId`,
			{ credentialId },
		);
		return Number(count);
	}

	it('stores a deleted credential that is not global by default', async () => {
		const credentialId = await insertDeletedCredential();

		const [row] = await context.runQuery<Array<{ isGlobal: boolean | number }>>(
			`SELECT ${column('isGlobal')} AS "isGlobal" FROM ${table('deleted_credential')} WHERE ${column('credentialId')} = :credentialId`,
			{ credentialId },
		);
		expect(Boolean(row.isGlobal)).toBe(false);
	});

	it('rejects a sharing for an unknown deleted credential', async () => {
		const projectId = await insertProject();

		await expect(insertSharing(nanoid(), projectId)).rejects.toThrow();
	});

	it('deletes the sharings with their deleted credential', async () => {
		const credentialId = await insertDeletedCredential(true);
		await insertSharing(credentialId, await insertProject());

		await context.runQuery(
			`DELETE FROM ${table('deleted_credential')} WHERE ${column('credentialId')} = :credentialId`,
			{ credentialId },
		);

		expect(await countSharings(credentialId)).toBe(0);
	});

	it('deletes the sharings with their project and keeps the deleted credential', async () => {
		const credentialId = await insertDeletedCredential();
		const projectId = await insertProject();
		await insertSharing(credentialId, projectId);

		await context.runQuery(`DELETE FROM ${table('project')} WHERE id = :id`, { id: projectId });

		expect(await countSharings(credentialId)).toBe(0);
		const rows = await context.runQuery<unknown[]>(
			`SELECT 1 FROM ${table('deleted_credential')} WHERE ${column('credentialId')} = :credentialId`,
			{ credentialId },
		);
		expect(rows).toHaveLength(1);
	});

	// Runs last: it reverts the migration and applies it again.
	it('down drops both tables, and up creates them again', async () => {
		await context.queryRunner.release();
		await undoLastSingleMigration();

		context = createTestMigrationContext(dataSource);
		await expect(
			context.runQuery(`SELECT 1 FROM ${table('deleted_credential_sharing')}`),
		).rejects.toThrow();
		await expect(
			context.runQuery(`SELECT 1 FROM ${table('deleted_credential')}`),
		).rejects.toThrow();
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);
		const credentialId = await insertDeletedCredential();
		await insertSharing(credentialId, await insertProject());
		expect(await countSharings(credentialId)).toBe(1);
	});
});
