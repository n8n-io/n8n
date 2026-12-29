import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	undoLastSingleMigration,
	type TestMigrationContext,
} from '@n8n/backend-test-utils';
import { DbConnection, SourceTypeSchema } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { jsonParse } from 'n8n-workflow';
import { v7 as uuidv7 } from 'uuid';

const MIGRATION_NAME = 'AddUserAvatar1798557600000';

const sourceTypes = SourceTypeSchema.options;
const previousSourceTypes = sourceTypes.filter((sourceType) => sourceType !== 'user_avatar');

describe('AddUserAvatar Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;
	const existingUserId = uuidv7();
	const projectId = uuidv7();

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	async function insertUser(id: string) {
		await context.runQuery(
			`INSERT INTO ${table('user')} (id, ${column('roleSlug')}) VALUES (:id, :roleSlug)`,
			{ id, roleSlug: 'global:member' },
		);
	}

	async function insertBinary(sourceType: string) {
		await context.runQuery(
			`INSERT INTO ${table('binary_data')}
			 (${['fileId', 'sourceType', 'sourceId', 'data', 'fileSize'].map(column).join(', ')})
			 VALUES (:fileId, :sourceType, :sourceId, :data, 1)`,
			{ fileId: uuidv7(), sourceType, sourceId: 'test-source', data: Buffer.from([1]) },
		);
	}

	async function binarySourceTypes() {
		const rows = await context.runQuery<{ sourceType: string }[]>(
			`SELECT ${column('sourceType')} FROM ${table('binary_data')} ORDER BY ${column('sourceType')}`,
		);
		return rows.map((row) => row.sourceType);
	}

	async function projectRelationCount(userId: string) {
		const [{ count }] = await context.runQuery<{ count: number | string }[]>(
			`SELECT COUNT(*) AS count FROM ${table('project_relation')} WHERE ${column('userId')} = :userId`,
			{ userId },
		);
		return Number(count);
	}

	async function avatarOf(userId: string): Promise<unknown> {
		const [row] = await context.runQuery<{ avatar: unknown }[]>(
			`SELECT avatar FROM ${table('user')} WHERE id = :userId`,
			{ userId },
		);
		return typeof row.avatar === 'string' ? jsonParse<unknown>(row.avatar) : row.avatar;
	}

	async function avatarColumn() {
		const user = await context.queryRunner.getTable(`${context.tablePrefix}user`);
		return user?.findColumnByName('avatar');
	}

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);

		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();

		await initDbUpToMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);
		await insertUser(existingUserId);
		await context.runQuery(
			`INSERT INTO ${table('project')} (id, name, type) VALUES (:id, :name, :type)`,
			{ id: projectId, name: 'Acme', type: 'team' },
		);
		// `project_relation` deletes with its user, so `down` loses it if SQLite rebuilds `user`.
		await context.runQuery(
			`INSERT INTO ${table('project_relation')} (${column('projectId')}, ${column('userId')}, role) VALUES (:projectId, :userId, :role)`,
			{ projectId, userId: existingUserId, role: 'project:editor' },
		);
		for (const sourceType of previousSourceTypes) await insertBinary(sourceType);
		// Release the connection: on SQLite the migration waits for its write lock.
		await context.queryRunner.release();

		await runSingleMigration(MIGRATION_NAME);
	});

	async function beginTestTransaction() {
		context = createTestMigrationContext(dataSource);
		await context.queryRunner.startTransaction();
	}

	beforeEach(beginTestTransaction);

	afterEach(async () => {
		if (context.queryRunner.isTransactionActive) await context.queryRunner.rollbackTransaction();
		if (!context.queryRunner.isReleased) await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	it('leaves an existing user without a picture, and keeps the rows that reference the user', async () => {
		expect(await avatarOf(existingUserId)).toBeNull();
		expect(await projectRelationCount(existingUserId)).toBe(1);
	});

	it('stores a picture record', async () => {
		const record = { source: 'generated', background: 'gray-dark' };

		await context.runQuery(`UPDATE ${table('user')} SET avatar = :avatar WHERE id = :userId`, {
			avatar: JSON.stringify(record),
			userId: existingUserId,
		});

		expect(await avatarOf(existingUserId)).toEqual(record);
	});

	it('keeps the binaries of every earlier source type', async () => {
		expect(await binarySourceTypes()).toEqual([...previousSourceTypes].sort());
	});

	// One source type per test: on PostgreSQL a rejected insert aborts the transaction.
	it.each(sourceTypes)('accepts a binary of source type %s', async (sourceType) => {
		await expect(insertBinary(sourceType)).resolves.not.toThrow();
	});

	it('rejects a binary of an unknown source type', async () => {
		await expect(insertBinary('unknown_source')).rejects.toThrow();
	});

	it('removes only avatar data on rollback and accepts avatars again after reapplying', async () => {
		await insertBinary('user_avatar');
		expect(await binarySourceTypes()).toEqual([...sourceTypes].sort());

		// The migration runs on a separate connection and must see the avatar.
		await context.queryRunner.commitTransaction();
		await context.queryRunner.release();
		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);

		expect(await avatarColumn()).toBeUndefined();
		expect(await projectRelationCount(existingUserId)).toBe(1);
		expect(await binarySourceTypes()).toEqual([...previousSourceTypes].sort());
		await expect(insertBinary('user_avatar')).rejects.toThrow();

		await context.queryRunner.release();
		await runSingleMigration(MIGRATION_NAME);
		await beginTestTransaction();

		expect(await avatarColumn()).toMatchObject({
			type: context.isPostgres ? 'json' : 'text',
			isNullable: true,
		});
		expect(await avatarOf(existingUserId)).toBeNull();
		expect(await projectRelationCount(existingUserId)).toBe(1);
		await insertBinary('user_avatar');
		expect(await binarySourceTypes()).toEqual([...sourceTypes].sort());
	});
});
