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

const MIGRATION_NAME = 'AddServiceAccountOwnerToOAuthClients1796219697237';

type ClientRow = Record<string, unknown> & { id: string };

describe('AddServiceAccountOwnerToOAuthClients Migration', () => {
	let dataSource: DataSource;
	let context: TestMigrationContext;

	const personId = uuidv7();
	const serviceAccountId = uuidv7();
	const otherServiceAccountId = uuidv7();
	const systemSourceId = 'system-source';
	const otherSourceId = 'other-source';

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
		await insertUser(personId, 'person');
		for (const id of [serviceAccountId, otherServiceAccountId]) {
			await insertUser(id, 'service');
			await context.runQuery(
				`INSERT INTO ${table('service_account_details')} (${column('userId')}, name) VALUES (:id, 'Deploy bot')`,
				{ id },
			);
		}
		for (const id of [systemSourceId, otherSourceId]) {
			await context.runQuery(
				`INSERT INTO ${table('trusted_source')} (id, name, type, issuer, ${column('managedBy')}, status, ${column('configVersion')}, config)
				 VALUES (:id, :id, 'oauth2', :issuer, 'system', 'healthy', 1, '{}')`,
				{ id, issuer: `https://${id}.example.com` },
			);
		}
		// An existing client with a plain-text secret and a token, as before the migration.
		await insertClient({ id: 'existing-client', clientSecret: 'existing-secret' });
		await context.runQuery(
			`INSERT INTO ${table('oauth_access_tokens')} (token, ${column('clientId')}, ${column('userId')}) VALUES ('existing-token', 'existing-client', :personId)`,
			{ personId },
		);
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

	async function insertUser(id: string, kind: string) {
		await context.runQuery(
			`INSERT INTO ${table('user')} (id, ${column('roleSlug')}, ${column('kind')}) VALUES (:id, :roleSlug, :kind)`,
			{ id, roleSlug: 'global:member', kind },
		);
	}

	/** Inserts the columns that the previous version writes, plus any owner columns. */
	async function insertClient(values: Record<string, string | null>) {
		const row: Record<string, string | null> = {
			name: 'Client',
			redirectUris: '[]',
			grantTypes: '["client_credentials"]',
			...values,
		};
		const names = Object.keys(row);
		await context.runQuery(
			`INSERT INTO ${table('oauth_clients')} (${names.map(column).join(', ')}) VALUES (${names.map((n) => `:${n}`).join(', ')})`,
			row,
		);
	}

	async function selectClients(): Promise<ClientRow[]> {
		return await context.runQuery<ClientRow[]>(
			`SELECT * FROM ${table('oauth_clients')} ORDER BY id`,
		);
	}

	async function columnNames(): Promise<string[]> {
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string }>>(
				`PRAGMA table_info(${table('oauth_clients')})`,
			);
			return rows.map((r) => r.name);
		}
		const rows = await context.runQuery<Array<{ column_name: string }>>(
			'SELECT column_name FROM information_schema.columns WHERE table_name = :name',
			{ name: `${context.tablePrefix}oauth_clients` },
		);
		return rows.map((r) => r.column_name);
	}

	/** Type and nullability of the owner columns, as the engine reports them. */
	async function ownerColumns(): Promise<Array<{ name: string; type: string; nullable: boolean }>> {
		const owner = ['serviceAccountId', 'trustedSourceId'];
		if (context.isSqlite) {
			const rows = await context.runQuery<Array<{ name: string; type: string; notnull: number }>>(
				`PRAGMA table_info(${table('oauth_clients')})`,
			);
			return rows
				.filter((r) => owner.includes(r.name))
				.map((r) => ({ name: r.name, type: r.type.toLowerCase(), nullable: r.notnull === 0 }))
				.sort((a, b) => a.name.localeCompare(b.name));
		}
		const rows = await context.runQuery<
			Array<{
				column_name: string;
				data_type: string;
				character_maximum_length: number | null;
				is_nullable: string;
			}>
		>(
			`SELECT column_name, data_type, character_maximum_length, is_nullable
			 FROM information_schema.columns WHERE table_name = :name`,
			{ name: `${context.tablePrefix}oauth_clients` },
		);
		return rows
			.filter((r) => owner.includes(r.column_name))
			.map((r) => ({
				name: r.column_name,
				type:
					r.data_type === 'character varying'
						? `varchar(${r.character_maximum_length})`
						: r.data_type,
				nullable: r.is_nullable === 'YES',
			}))
			.sort((a, b) => a.name.localeCompare(b.name));
	}

	async function foreignKeys(): Promise<
		Array<{ column: string; table: string; onDelete: string }>
	> {
		if (context.isSqlite) {
			const rows = await context.runQuery<
				Array<{ from: string; table: string; on_delete: string }>
			>(`PRAGMA foreign_key_list(${table('oauth_clients')})`);
			return rows
				.map((r) => ({ column: r.from, table: r.table, onDelete: r.on_delete }))
				.sort((a, b) => a.column.localeCompare(b.column));
		}
		const rows = await context.runQuery<
			Array<{ column: string; table: string; on_delete: string }>
		>(
			`SELECT kcu.column_name AS column, ccu.table_name AS table, rc.delete_rule AS on_delete
			 FROM information_schema.referential_constraints rc
			 JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = rc.constraint_name
			 JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = rc.constraint_name
			 WHERE kcu.table_name = :name`,
			{ name: `${context.tablePrefix}oauth_clients` },
		);
		return rows
			.map((r) => ({ column: r.column, table: r.table, onDelete: r.on_delete }))
			.sort((a, b) => a.column.localeCompare(b.column));
	}

	describe('up', () => {
		it('adds nullable owner columns with cascading foreign keys', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await ownerColumns()).toEqual([
				{
					name: 'serviceAccountId',
					// Matches the type of `service_account_details.userId` on each engine.
					type: context.isSqlite ? 'varchar' : 'uuid',
					nullable: true,
				},
				{ name: 'trustedSourceId', type: 'varchar(36)', nullable: true },
			]);
			const prefix = context.tablePrefix;
			expect(await foreignKeys()).toEqual([
				{
					column: 'serviceAccountId',
					table: `${prefix}service_account_details`,
					onDelete: 'CASCADE',
				},
				{ column: 'trustedSourceId', table: `${prefix}trusted_source`, onDelete: 'CASCADE' },
			]);
		});

		it('leaves existing clients and their tokens unchanged', async () => {
			const before = await selectClients();

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			const after = await selectClients();
			expect(after).toEqual([{ ...before[0], serviceAccountId: null, trustedSourceId: null }]);
			const tokens = await context.runQuery<unknown[]>(
				`SELECT token FROM ${table('oauth_access_tokens')}`,
			);
			expect(tokens).toHaveLength(1);
		});

		it('accepts a client written by the previous version', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await insertClient({ id: 'new-unowned', clientSecret: 'plain' });

			expect((await selectClients()).map((c) => c.id)).toContain('new-unowned');
		});

		it('allows one client for each service account and trusted source', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await insertClient({ id: 'a', serviceAccountId, trustedSourceId: systemSourceId });
			await insertClient({ id: 'b', serviceAccountId, trustedSourceId: otherSourceId });
			await insertClient({
				id: 'c',
				serviceAccountId: otherServiceAccountId,
				trustedSourceId: systemSourceId,
			});

			await expect(
				insertClient({ id: 'd', serviceAccountId, trustedSourceId: systemSourceId }),
			).rejects.toThrow();
		});

		it('refuses an owner without a trusted source, and a trusted source without an owner', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await expect(insertClient({ id: 'a', serviceAccountId })).rejects.toThrow();
			await expect(insertClient({ id: 'b', trustedSourceId: systemSourceId })).rejects.toThrow();
		});

		it('refuses a plain-text secret on the client of a service account', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await expect(
				insertClient({
					id: 'a',
					serviceAccountId,
					trustedSourceId: systemSourceId,
					clientSecret: 'plain',
				}),
			).rejects.toThrow();
		});

		it('refuses an owner that is not a service account', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			await expect(
				insertClient({ id: 'a', serviceAccountId: personId, trustedSourceId: systemSourceId }),
			).rejects.toThrow();
		});

		it('deletes the client and its tokens with the service account', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));
			await insertClient({ id: 'owned', serviceAccountId, trustedSourceId: systemSourceId });
			// The token belongs to the person, so only the cascade from the client can remove it.
			await context.runQuery(
				`INSERT INTO ${table('oauth_access_tokens')} (token, ${column('clientId')}, ${column('userId')}) VALUES ('owned-token', 'owned', :personId)`,
				{ personId },
			);

			await context.runQuery(`DELETE FROM ${table('user')} WHERE id = :serviceAccountId`, {
				serviceAccountId,
			});

			expect((await selectClients()).map((c) => c.id)).toEqual(['existing-client']);
			const tokens = await context.runQuery<Array<{ token: string }>>(
				`SELECT token FROM ${table('oauth_access_tokens')}`,
			);
			expect(tokens.map((t) => t.token)).toEqual(['existing-token']);
		});
	});

	describe('down', () => {
		it('removes the owner columns, keeps all clients, and can run up again', async () => {
			await migrate(async () => await runSingleMigration(MIGRATION_NAME));
			await insertClient({ id: 'owned', serviceAccountId, trustedSourceId: systemSourceId });

			await migrate(async () => await undoLastSingleMigration());

			expect(await columnNames()).not.toEqual(expect.arrayContaining(['serviceAccountId']));
			expect(await columnNames()).not.toEqual(expect.arrayContaining(['trustedSourceId']));
			expect(await foreignKeys()).toEqual([]);
			expect((await selectClients()).map((c) => c.id)).toEqual(['existing-client', 'owned']);
			const tokens = await context.runQuery<unknown[]>(
				`SELECT token FROM ${table('oauth_access_tokens')}`,
			);
			expect(tokens).toHaveLength(1);

			await migrate(async () => await runSingleMigration(MIGRATION_NAME));

			expect(await columnNames()).toEqual(
				expect.arrayContaining(['serviceAccountId', 'trustedSourceId']),
			);
		});
	});
});
