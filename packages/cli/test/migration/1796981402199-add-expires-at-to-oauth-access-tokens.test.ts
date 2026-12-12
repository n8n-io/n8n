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
import { v7 as uuidv7 } from 'uuid';

const MIGRATION_NAME = 'AddExpiresAtToOAuthAccessTokens1796981402199';
const HOUR = 60 * 60 * 1000;

describe('AddExpiresAtToOAuthAccessTokens Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const personId = uuidv7();
	const clientId = 'registered-client';

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const setup = createTestMigrationContext(dataSource);
		await setup.queryRunner.clearDatabase();
		await setup.queryRunner.release();
		await initDbUpToMigration(MIGRATION_NAME);

		context = createTestMigrationContext(dataSource);
		await context.runQuery(
			`INSERT INTO ${table('user')} (id, ${column('roleSlug')}, ${column('kind')}) VALUES (:personId, :roleSlug, 'person')`,
			// A parameter: the colon in the slug would read as a named parameter.
			{ personId, roleSlug: 'global:member' },
		);
		await context.runQuery(
			`INSERT INTO ${table('oauth_clients')} (id, name, ${column('redirectUris')}, ${column('grantTypes')})
			 VALUES (:clientId, 'Registered client', '[]', '["authorization_code"]')`,
			{ clientId },
		);
		// A token as the previous version writes it.
		await insertToken('existing-token');
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	const table = (name: string) => context.escape.tableName(name);
	const column = (name: string) => context.escape.columnName(name);

	/** Release the connection: on SQLite the migration waits for its write lock. */
	async function migrate(run: () => Promise<void>) {
		await context.queryRunner.release();
		await run();
		context = createTestMigrationContext(dataSource);
	}

	/** Inserts only the columns that the previous version writes. */
	async function insertToken(token: string) {
		await context.runQuery(
			`INSERT INTO ${table('oauth_access_tokens')} (token, ${column('clientId')}, ${column('userId')})
			 VALUES (:token, :clientId, :personId)`,
			{ token, clientId, personId },
		);
	}

	async function selectTokens(): Promise<Array<Record<string, unknown>>> {
		return await context.runQuery(`SELECT * FROM ${table('oauth_access_tokens')} ORDER BY token`);
	}

	/** Type and nullability of the expiry column of the access tokens, as the engine reports them. */
	async function expiryColumn(): Promise<{ type: string; nullable: boolean } | undefined> {
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string; type: string; notnull: number }>>(
				`PRAGMA table_info(${table('oauth_access_tokens')})`,
			);
			const found = rows.find((r) => r.name === 'expiresAt');
			return found && { type: found.type.toLowerCase(), nullable: found.notnull === 0 };
		}
		const rows = await context.runQuery<Array<{ data_type: string; is_nullable: string }>>(
			`SELECT data_type, is_nullable FROM information_schema.columns
			 WHERE table_name = :name AND column_name = 'expiresAt'`,
			{ name: `${context.tablePrefix}oauth_access_tokens` },
		);
		return rows[0] && { type: rows[0].data_type, nullable: rows[0].is_nullable === 'YES' };
	}

	/** The column lists of the indexes on one table. */
	async function indexedColumns(tableName: string): Promise<string[][]> {
		if (context.isSqlite) {
			const indexes = await context.runQuery<Array<{ name: string }>>(
				`PRAGMA index_list(${table(tableName)})`,
			);
			const columns: string[][] = [];
			for (const { name } of indexes) {
				const info = await context.runQuery<Array<{ name: string }>>(
					`PRAGMA index_info(${column(name)})`,
				);
				columns.push(info.map((r) => r.name));
			}
			return columns;
		}
		const rows = await context.runQuery<Array<{ columns: string[] }>>(
			`SELECT array_agg(a.attname::text ORDER BY k.ordinality) AS columns
			 FROM pg_index i
			 JOIN pg_class t ON t.oid = i.indrelid
			 JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ordinality) ON true
			 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
			 WHERE t.relname = :name
			 GROUP BY i.indexrelid`,
			{ name: `${context.tablePrefix}${tableName}` },
		);
		return rows.map((r) => r.columns);
	}

	describe('up', () => {
		it('gives an existing access token an expiry one hour after the migration', async () => {
			const before = Date.now();

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			const after = Date.now();
			const [token] = await selectTokens();
			// A number on SQLite, a string on Postgres.
			const expiresAt = Number(token.expiresAt);
			expect(expiresAt).toBeGreaterThanOrEqual(before + HOUR);
			expect(expiresAt).toBeLessThanOrEqual(after + HOUR);
		});

		it('stores no expiry for a token that the previous version writes after the migration', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await insertToken('new-token');

			expect(await expiryColumn()).toEqual({ type: 'bigint', nullable: true });
			const tokens = await selectTokens();
			expect(tokens.find((t) => t.token === 'new-token')?.expiresAt).toBeNull();
		});

		it('adds an index on the expiry to both token tables', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await indexedColumns('oauth_access_tokens')).toContainEqual(['expiresAt']);
			expect(await indexedColumns('oauth_refresh_tokens')).toContainEqual(['expiresAt']);
		});
	});

	describe('down', () => {
		it('removes the expiry column and both indexes, keeps the tokens, and can run up again', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));
			await insertToken('new-token');

			await migrate(async () => await undoLastSingleMigration());

			expect(await expiryColumn()).toBeUndefined();
			expect(await indexedColumns('oauth_access_tokens')).not.toContainEqual(['expiresAt']);
			expect(await indexedColumns('oauth_refresh_tokens')).not.toContainEqual(['expiresAt']);
			expect((await selectTokens()).map((t) => t.token)).toEqual(['existing-token', 'new-token']);

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await expiryColumn()).toEqual({ type: 'bigint', nullable: true });
		});
	});
});
