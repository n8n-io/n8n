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
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface SqliteColumnInfo {
	name: string;
	notnull: number;
}

interface PgColumnInfo {
	column_name: string;
	is_nullable: string;
}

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

	async function insertUser(context: TestMigrationContext, id: string) {
		const table = context.escape.tableName('user');
		await context.runQuery(
			`INSERT INTO ${table} ("id", "email", "firstName", "lastName", "password", "roleSlug", "createdAt", "updatedAt")
			 VALUES (:id, :email, :firstName, :lastName, :password, :roleSlug, :createdAt, :updatedAt)`,
			{
				id,
				email: `${id}@test.com`,
				firstName: 'Test',
				lastName: 'User',
				password: 'hashed',
				roleSlug: 'global:member',
				createdAt: new Date(),
				updatedAt: new Date(),
			},
		);
	}

	async function insertClient(context: TestMigrationContext, id: string) {
		const table = context.escape.tableName('oauth_clients');
		await context.runQuery(
			`INSERT INTO ${table} ("id", "name", "redirectUris", "grantTypes", "createdAt", "updatedAt")
			 VALUES (:id, :name, :redirectUris, :grantTypes, :createdAt, :updatedAt)`,
			{
				id,
				name: 'Test Client',
				redirectUris: JSON.stringify(['https://example.com/callback']),
				grantTypes: JSON.stringify(['authorization_code']),
				createdAt: new Date(),
				updatedAt: new Date(),
			},
		);
	}

	async function insertRefreshToken(
		context: TestMigrationContext,
		token: string,
		extra: { familyId: string; consumedAt: number | null } | null = null,
	) {
		const table = context.escape.tableName(TABLE);
		const extraColumns = extra ? ', "familyId", "consumedAt"' : '';
		const extraValues = extra ? ', :familyId, :consumedAt' : '';
		await context.runQuery(
			`INSERT INTO ${table} ("token", "clientId", "userId", "expiresAt", "resource", "createdAt", "updatedAt"${extraColumns})
			 VALUES (:token, :clientId, :userId, :expiresAt, :resource, :createdAt, :updatedAt${extraValues})`,
			{
				token,
				clientId,
				userId,
				expiresAt: Date.now() + 60_000,
				resource: 'https://n8n.example.com/mcp-server/http',
				createdAt: new Date(),
				updatedAt: new Date(),
				...(extra ?? {}),
			},
		);
	}

	async function getTokens(context: TestMigrationContext) {
		const table = context.escape.tableName(TABLE);
		return await context.runQuery<Array<Record<string, unknown>>>(
			`SELECT * FROM ${table} ORDER BY ${context.escape.columnName('token')}`,
		);
	}

	async function getColumnMeta(
		context: TestMigrationContext,
		columnName: string,
	): Promise<{ nullable: boolean } | undefined> {
		if (context.isSqlite) {
			const rows = (await context.queryRunner.query(
				`PRAGMA table_info(${context.escape.tableName(TABLE)})`,
			)) as SqliteColumnInfo[];
			const col = rows.find((r) => r.name === columnName);
			return col && { nullable: col.notnull === 0 };
		}
		const rows = (await context.queryRunner.query(
			'SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
			[`${context.tablePrefix}${TABLE}`, columnName],
		)) as PgColumnInfo[];
		return rows[0] && { nullable: rows[0].is_nullable === 'YES' };
	}

	async function hasFamilyIndex(context: TestMigrationContext): Promise<boolean> {
		const tableName = `${context.tablePrefix}${TABLE}`;
		const rows = (await context.queryRunner.query(
			context.isSqlite
				? "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name LIKE '%familyId%'"
				: "SELECT indexname FROM pg_indexes WHERE tablename = $1 AND indexname LIKE '%familyId%'",
			[tableName],
		)) as unknown[];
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

		it('accepts an insert that omits familyId, as an instance of the previous release makes', async () => {
			await runSingleMigration(MIGRATION_NAME);

			const context = createTestMigrationContext(dataSource);
			await insertRefreshToken(context, 'token-from-previous-release');

			const rows = await getTokens(context);
			expect(rows).toHaveLength(1);
			expect(rows[0].familyId).toEqual(expect.stringMatching(UUID_V4));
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
			expect(familyA).toEqual(expect.stringMatching(UUID_V4));
			expect(familyB).toEqual(expect.stringMatching(UUID_V4));
			expect(familyA).not.toBe(familyB);
			expect(rows.map((row) => row.consumedAt)).toEqual([null, null]);
			await postContext.queryRunner.release();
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
			const replayContext = createTestMigrationContext(dataSource);
			const replayed = await getTokens(replayContext);
			expect(replayed.map((row) => row.token)).toEqual(['token-current']);
			expect(replayed[0].familyId).toEqual(expect.stringMatching(UUID_V4));
			expect(replayed[0].consumedAt).toBeNull();
			expect(await getColumnMeta(replayContext, 'familyId')).toEqual({ nullable: false });
			expect(await hasFamilyIndex(replayContext)).toBe(true);
			await replayContext.queryRunner.release();
		});
	});
});
