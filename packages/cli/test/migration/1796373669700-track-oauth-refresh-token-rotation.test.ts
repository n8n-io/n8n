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
import { randomUUID } from 'node:crypto';

const MIGRATION_NAME = 'TrackOAuthRefreshTokenRotation1796373669700';
const TABLE = 'oauth_refresh_tokens';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Row = Record<string, unknown>;

describe('TrackOAuthRefreshTokenRotation Migration', () => {
	let dataSource: DataSource;
	let clientId: string;
	let userId: string;

	beforeAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const context = createTestMigrationContext(dataSource);
		await context.queryRunner.clearDatabase();
		await context.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);

		clientId = nanoid(16);
		userId = randomUUID();
		const seedContext = createTestMigrationContext(dataSource);
		await insertUser(seedContext, userId);
		await insertClient(seedContext, clientId);
		await seedContext.queryRunner.release();
	});

	afterAll(async () => {
		const dbConnection = Container.get(DbConnection);
		await dbConnection.close();
	});

	/** Runs a query with named parameters and the placeholder style of the current database. */
	async function runQuery<T = Row[]>(
		context: TestMigrationContext,
		sql: string,
		namedParameters: Record<string, unknown> = {},
	): Promise<T> {
		const [query, parameters] = context.queryRunner.connection.driver.escapeQueryWithParameters(
			sql,
			namedParameters,
			{},
		);
		return (await context.queryRunner.query(query, parameters)) as T;
	}

	async function insertRow(context: TestMigrationContext, table: string, values: Row) {
		const names = Object.keys(values);
		const columns = names.map((name) => context.escape.columnName(name)).join(', ');
		const placeholders = names.map((name) => `:${name}`).join(', ');
		await runQuery(
			context,
			`INSERT INTO ${context.escape.tableName(table)} (${columns}) VALUES (${placeholders})`,
			values,
		);
	}

	async function insertUser(context: TestMigrationContext, id: string) {
		await insertRow(context, 'user', {
			id,
			email: `${id}@test.com`,
			firstName: 'Test',
			lastName: 'User',
			password: 'hashed',
			roleSlug: 'global:member',
			createdAt: new Date(),
			updatedAt: new Date(),
		});
	}

	async function insertClient(context: TestMigrationContext, id: string) {
		await insertRow(context, 'oauth_clients', {
			id,
			name: 'Test Client',
			redirectUris: JSON.stringify(['https://example.com/callback']),
			grantTypes: JSON.stringify(['authorization_code']),
			createdAt: new Date(),
			updatedAt: new Date(),
		});
	}

	async function insertRefreshToken(
		context: TestMigrationContext,
		token: string,
		extra: { familyId: string; consumedAt: number | null } | null = null,
	) {
		await insertRow(context, TABLE, {
			token,
			clientId,
			userId,
			expiresAt: Date.now() + 60_000,
			createdAt: new Date(),
			updatedAt: new Date(),
			...(extra ?? {}),
		});
	}

	async function getTokens(context: TestMigrationContext) {
		return await runQuery(
			context,
			`SELECT * FROM ${context.escape.tableName(TABLE)} ORDER BY ${context.escape.columnName('token')}`,
		);
	}

	async function getColumnMeta(
		context: TestMigrationContext,
		columnName: string,
	): Promise<{ nullable: boolean } | undefined> {
		if (context.isSqlite) {
			const rows = await runQuery<Array<{ name: string; notnull: number }>>(
				context,
				`PRAGMA table_info(${context.escape.tableName(TABLE)})`,
			);
			const col = rows.find((r) => r.name === columnName);
			return col && { nullable: col.notnull === 0 };
		}
		const schemaFilter = context.isMysql
			? 'table_schema = DATABASE()'
			: 'table_schema = current_schema()';
		const rows = await runQuery<Row[]>(
			context,
			`SELECT is_nullable AS nullable FROM information_schema.columns WHERE ${schemaFilter} AND table_name = :table AND column_name = :column`,
			{ table: `${context.tablePrefix}${TABLE}`, column: columnName },
		);
		return rows[0] && { nullable: rows[0].nullable === 'YES' };
	}

	async function hasFamilyIndex(context: TestMigrationContext): Promise<boolean> {
		const table = `${context.tablePrefix}${TABLE}`;
		let rows: unknown[];
		if (context.isSqlite) {
			rows = await runQuery(
				context,
				"SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = :table AND name LIKE '%familyId%'",
				{ table },
			);
		} else if (context.isPostgres) {
			rows = await runQuery(
				context,
				"SELECT indexname FROM pg_indexes WHERE tablename = :table AND indexname LIKE '%familyId%'",
				{ table },
			);
		} else {
			rows = await runQuery(
				context,
				`SHOW INDEXES FROM ${context.escape.tableName(TABLE)} WHERE Column_name = 'familyId'`,
			);
		}
		return rows.length > 0;
	}

	describe('up', () => {
		it('adds a NOT NULL familyId and a nullable consumedAt column', async () => {
			await runSingleMigration(MIGRATION_NAME);
			const context = createTestMigrationContext(dataSource);

			expect(await getColumnMeta(context, 'familyId')).toEqual({ nullable: false });
			expect(await getColumnMeta(context, 'consumedAt')).toEqual({ nullable: true });

			await context.queryRunner.release();
		});

		it('adds an index on familyId', async () => {
			await runSingleMigration(MIGRATION_NAME);
			const context = createTestMigrationContext(dataSource);

			expect(await hasFamilyIndex(context)).toBe(true);

			await context.queryRunner.release();
		});

		it('starts a separate family for each existing token, and leaves it unused', async () => {
			const context = createTestMigrationContext(dataSource);
			await insertRefreshToken(context, 'token-a');
			await insertRefreshToken(context, 'token-b');
			await context.queryRunner.release();

			await runSingleMigration(MIGRATION_NAME);

			const postContext = createTestMigrationContext(dataSource);
			const rows = await getTokens(postContext);
			expect(rows).toHaveLength(2);
			const [familyA, familyB] = rows.map((row) => row.familyId);
			// MySQL UUID() makes version 1 UUIDs; Postgres and SQLite make version 4 UUIDs.
			const uuidFormat = postContext.isMysql ? UUID : UUID_V4;
			expect(familyA).toEqual(expect.stringMatching(uuidFormat));
			expect(familyB).toEqual(expect.stringMatching(uuidFormat));
			expect(familyA).not.toBe(familyB);
			expect(rows.map((row) => row.consumedAt)).toEqual([null, null]);
			await postContext.queryRunner.release();
		});

		it('generates familyId for an insert that omits it, and requires it on MySQL', async () => {
			await runSingleMigration(MIGRATION_NAME);
			const context = createTestMigrationContext(dataSource);

			if (context.isMysql) {
				// MySQL and MariaDB have no database default; the application always sets familyId.
				await expect(insertRefreshToken(context, 'token-without-family')).rejects.toThrow(
					/familyId/,
				);
				await context.queryRunner.release();
				return;
			}

			await insertRefreshToken(context, 'token-without-family-1');
			await insertRefreshToken(context, 'token-without-family-2');

			const rows = await getTokens(context);
			expect(rows).toHaveLength(2);
			expect(rows[0].familyId).toEqual(expect.stringMatching(UUID_V4));
			expect(rows[1].familyId).toEqual(expect.stringMatching(UUID_V4));
			expect(rows[0].familyId).not.toBe(rows[1].familyId);
			await context.queryRunner.release();
		});
	});

	describe('down', () => {
		it('removes consumed tokens and drops both columns and the index, and up runs again after it', async () => {
			await runSingleMigration(MIGRATION_NAME);
			const context = createTestMigrationContext(dataSource);
			const familyId = randomUUID();
			await insertRefreshToken(context, 'token-consumed', { familyId, consumedAt: Date.now() });
			await insertRefreshToken(context, 'token-current', { familyId, consumedAt: null });
			await context.queryRunner.release();

			await undoLastSingleMigration();

			const postContext = createTestMigrationContext(dataSource);
			const rows = await getTokens(postContext);
			expect(rows.map((row) => row.token)).toEqual(['token-current']);
			expect(await getColumnMeta(postContext, 'familyId')).toBeUndefined();
			expect(await getColumnMeta(postContext, 'consumedAt')).toBeUndefined();
			expect(await hasFamilyIndex(postContext)).toBe(false);
			await postContext.queryRunner.release();

			await runSingleMigration(MIGRATION_NAME);

			// The row that `down` kept gets a family again, so the round trip works.
			const rerunContext = createTestMigrationContext(dataSource);
			const rerun = await getTokens(rerunContext);
			expect(rerun.map((row) => row.token)).toEqual(['token-current']);
			expect(rerun[0].familyId).toEqual(expect.stringMatching(UUID));
			expect(rerun[0].consumedAt).toBeNull();
			expect(await getColumnMeta(rerunContext, 'familyId')).toEqual({ nullable: false });
			expect(await hasFamilyIndex(rerunContext)).toBe(true);
			await rerunContext.queryRunner.release();
		});
	});
});
