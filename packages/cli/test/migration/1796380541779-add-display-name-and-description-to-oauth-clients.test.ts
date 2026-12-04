import {
	createTestMigrationContext,
	initDbUpToMigration,
	runSingleMigration,
	type TestMigrationContext,
	undoLastSingleMigration,
} from '@n8n/backend-test-utils';
import { DbConnection } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { nanoid } from 'nanoid';
import { randomUUID } from 'node:crypto';

const migrationName = 'AddDisplayNameAndDescriptionToOAuthClients1796380541779';

type Row = Record<string, string | number | null>;

describe('AddDisplayNameAndDescriptionToOAuthClients migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;
	let token: string;

	beforeAll(async () => {
		await Container.get(DbConnection).init();
		dataSource = Container.get(DataSource);
	});

	beforeEach(async () => {
		const initial = createTestMigrationContext(dataSource);
		try {
			await initial.queryRunner.clearDatabase();
		} finally {
			await initial.queryRunner.release();
		}
		await initDbUpToMigration(migrationName);
		context = createTestMigrationContext(dataSource);

		const userId = randomUUID();
		const clientId = nanoid(16);
		token = nanoid();
		await insertRow('user', { id: userId, email: `${userId}@test.com` });
		await insertRow('oauth_clients', {
			id: clientId,
			name: 'Test Client',
			redirectUris: JSON.stringify(['https://example.com/callback']),
			grantTypes: JSON.stringify(['authorization_code']),
		});
		await insertRow('oauth_refresh_tokens', {
			token,
			clientId,
			userId,
			resource: 'https://example.com/mcp',
			expiresAt: Date.now() + 60_000,
		});
	});

	afterEach(async () => {
		await context.queryRunner.release();
	});

	afterAll(async () => {
		await Container.get(DbConnection).close();
	});

	/** Releases the test connection while the migration runs: SQLite would wait on it. */
	async function migrate() {
		await context.queryRunner.release();
		await runSingleMigration(migrationName);
		context = createTestMigrationContext(dataSource);
	}

	async function revert() {
		await context.queryRunner.release();
		await undoLastSingleMigration();
		context = createTestMigrationContext(dataSource);
	}

	const column = (name: string) => context.escape.columnName(name);

	async function insertRow(tableName: string, values: Row) {
		const names = Object.keys(values);
		await context.runQuery(
			`INSERT INTO ${context.escape.tableName(tableName)} (${names.map(column).join(', ')})
			 VALUES (${names.map((name) => `:${name}`).join(', ')})`,
			values,
		);
	}

	/** Returns the column type in lower case, with the length for varchar, or undefined. */
	async function getColumn(name: string) {
		if (context.isSqlite) {
			const rows: Array<{ name: string; type: string; notnull: number }> =
				await context.queryRunner.query(
					`PRAGMA table_info(${context.escape.tableName('oauth_clients')})`,
				);
			const row = rows.find((r) => r.name === name);
			return row && { type: row.type.toLowerCase(), nullable: row.notnull === 0 };
		}
		const rows: Array<{
			data_type: string;
			character_maximum_length: number | null;
			is_nullable: string;
		}> = await context.queryRunner.query(
			'SELECT data_type, character_maximum_length, is_nullable FROM information_schema.columns WHERE table_name = $1 AND column_name = $2',
			[`${context.tablePrefix}oauth_clients`, name],
		);
		const row = rows[0];
		if (!row) return undefined;
		const type =
			row.data_type === 'character varying'
				? `varchar(${row.character_maximum_length})`
				: row.data_type;
		return { type, nullable: row.is_nullable === 'YES' };
	}

	async function countRefreshTokens() {
		const rows: Array<{ token: string }> = await context.runQuery(
			`SELECT ${column('token')} FROM ${context.escape.tableName('oauth_refresh_tokens')} WHERE ${column('token')} = :token`,
			{ token },
		);
		return rows.length;
	}

	it('adds nullable displayName and description columns', async () => {
		await migrate();

		expect(await getColumn('displayName')).toEqual({ type: 'varchar(255)', nullable: true });
		expect(await getColumn('description')).toEqual({ type: 'text', nullable: true });
	});

	it('keeps the rows that reference oauth_clients on migrate and revert', async () => {
		await migrate();
		expect(await countRefreshTokens()).toBe(1);

		await revert();
		expect(await countRefreshTokens()).toBe(1);
	});

	it('drops both columns on revert and can apply again', async () => {
		await migrate();
		await revert();

		expect(await getColumn('displayName')).toBeUndefined();
		expect(await getColumn('description')).toBeUndefined();

		await migrate();

		expect(await getColumn('displayName')).toBeDefined();
		expect(await getColumn('description')).toBeDefined();
	});
});
